package me.sectiontn.codepad.view

import android.graphics.RectF
import android.graphics.Typeface
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.widget.FrameLayout
import androidx.core.graphics.Insets
import me.sectiontn.codepad.core.CompletionBox
import me.sectiontn.codepad.core.CompletionConfig
import me.sectiontn.codepad.core.CompletionDisplay
import me.sectiontn.codepad.core.CompletionKey
import me.sectiontn.codepad.core.CompletionRow
import me.sectiontn.codepad.core.CompletionSide
import me.sectiontn.codepad.core.CompletionSpace
import me.sectiontn.codepad.view.SuggestionController.Phase
import kotlin.math.roundToInt

/** The suggestions the editor draws itself, in the root of its window: over everything, and never with the focus. */
internal class SuggestionOverlay(private val editor: View, private val list: CompletionController, private val host: Host) :
  SuggestionController.Screen, SuggestionPanel.Host {
  interface Host {
    val config: CompletionConfig

    /** Null without a theme for the list. */
    val colors: PopupColors?
    val typeface: Typeface

    /** In dp. */
    val fontSize: Float
    val keyboard: Keyboard

    /** The height in px of the app's bar on the keyboard. */
    val keyboardOffset: Int

    /** Scrolls and lays out what the next draw would, so the word is where it will be drawn. False in the middle of a batch. */
    fun settle(): Boolean

    fun wordInView(): Boolean

    /** The word in px of the window's root: its left edge and all the rows it is on. */
    fun wordBox(start: Int, end: Int, out: RectF)

    fun accept(id: Int): Boolean

    /** A tap at this place of the window's root took an item. */
    fun tapTaken(x: Float, y: Float)
  }

  private val controller = SuggestionController(list, this)
  private val handler = Handler(Looper.getMainLooper())
  private val density = editor.resources.displayMetrics.density
  private val back = BackCloser(editor) { list.key(CompletionKey.Escape) }
  private var popup: SuggestionPopup? = null
  private var strip: SuggestionStrip? = null

  // The panel in the root, which shows while the phase is not gone.
  private var panel: SuggestionPanel? = null
  private var ink: SuggestionInk? = null
  private var lookNow: SuggestionLook? = null

  // The box of the last frame while a popup is open, for the free width it was made in.
  private var box: CompletionBox? = null
  private var freeWidth = 0
  private var wanted = 0
  private val word = RectF()
  private val spot = IntArray(2)

  // What the keyboard took when the strip began to leave with it, 0 when it does not, and what to do at the end.
  private var ridesFrom = 0
  private var rideEnds: (() -> Unit)? = null
  private val endRide = Runnable { rideOver() }

  // Before the draw, so the list is in the frame of its letter and moves with the text.
  private var watched: ViewTreeObserver? = null
  private val beforeDraw = ViewTreeObserver.OnPreDrawListener {
    if (host.settle()) controller.draw()
    if (panel === strip) placeStrip()
    back.listen(takesBack)
    if (!list.open && controller.phase == Phase.Gone) unwatch()
    true
  }

  /** The panel in the window's root, for the instrumented tests. */
  val view: View? get() = panel

  /** Back closes the open list. With a keyboard up the system takes it for the keyboard, and the list goes with that. */
  val takesBack: Boolean get() = open && !host.keyboard.shown

  /** The rows Page Up and Page Down move by, 0 for a strip, which has no highlight. */
  val pageRows: Int get() = if (open && panel === popup) box?.rows ?: 0 else 0

  fun keyMoves() = controller.keyMoves()

  fun fontChanged() = controller.fontChanged()

  /** The room in px that a strip which any letter can bring takes over the keyboard, or over the navigation bar. */
  fun room(): Int {
    val height = styleNow().stripHeight
    return when (host.config.display) {
      CompletionDisplay.Strip -> height
      CompletionDisplay.Auto -> KeyboardInset.roomOnKeyboard(host.keyboard, editor.windowBars().bottom, height, density)
      CompletionDisplay.Popup, CompletionDisplay.App -> 0
    }
  }

  /** In the frame in which the keyboard moved. */
  fun keyboardChanged(before: Keyboard) {
    val bar = editor.windowBars().bottom
    fun up(keyboard: Keyboard) = keyboard.shown || keyboard.rest > bar
    if (list.open && up(before) && !up(host.keyboard)) list.hide()
    if (panel !== strip || controller.phase == Phase.Gone) {
      // A popup may have to make room for it.
      wake()
      return
    }
    placeStrip()
    if (ridesFrom == 0) return
    val share = SuggestionLayout.shareLeft(host.keyboard, bar, ridesFrom)
    if (share > 0f && host.keyboard.rest <= bar) strip?.sink(share) else rideOver()
  }

  /** The editor leaves its window, or draws no list any more. */
  fun stop() {
    controller.stop()
    unwatch()
    back.listen(false)
    val gone = panel ?: return
    panel = null
    popup = null
    strip = null
    // The root may be walking its children right now, so it lets go of this one after that.
    handler.post { (gone.parent as? ViewGroup)?.removeView(gone) }
  }

  override fun wake() {
    if ((!list.open && controller.phase == Phase.Gone) || !editor.isAttachedToWindow) return
    if (watched == null) watched = editor.viewTreeObserver.also { it.addOnPreDrawListener(beforeDraw) }
    editor.invalidate()
  }

  private fun unwatch() {
    val observer = watched ?: return
    watched = null
    (if (observer.isAlive) observer else editor.viewTreeObserver).removeOnPreDrawListener(beforeDraw)
  }

  override val look: SuggestionLook?
    get() {
      val colors = host.colors ?: return null
      val labels = host.config.labels
      val now = lookNow
      return if (now != null && now.colors === colors && now.labels === labels) now else SuggestionLook(colors, labels).also { lookNow = it }
    }

  override val stripStands: Boolean
    get() = when (host.config.display) {
      CompletionDisplay.Strip -> true
      CompletionDisplay.Auto -> docked()
      CompletionDisplay.Popup, CompletionDisplay.App -> false
    }

  private fun docked() = KeyboardInset.docked(host.keyboard, editor.windowBars().bottom, density)

  override fun wordInView(): Boolean = host.wordInView()

  override fun show(frame: SuggestionFrame): Boolean {
    val root = editor.rootView as? ViewGroup ?: return false
    if (frame.opens) box = null
    val ink = if (frame.opens || ink == null) inkNow() else ink!!
    this.ink = ink
    return if (frame.strip) showStrip(root, frame, ink) else showPopup(root, frame, ink)
  }

  private fun styleNow() = SuggestionStyle.of(host.fontSize, editor.resources.configuration.fontScale, list.byTouch, density)

  // The same fonts and sizes keep the rows of the last list.
  private fun inkNow(): SuggestionInk {
    val style = styleNow()
    return ink?.takeIf { it.style == style && it.typeface === host.typeface } ?: SuggestionInk(style, host.typeface, density)
  }

  private fun showPopup(root: ViewGroup, frame: SuggestionFrame, ink: SuggestionInk): Boolean {
    val look = look ?: return false
    val popup = popup ?: SuggestionPopup(editor.context, this).also { popup = it }
    val state = list.current
    host.wordBox(state.start, state.end, word)
    val area = area(root, if (docked()) host.keyboardOffset else 0)
    // Turned, folded or split, the window gives the list another place.
    if (area.right - area.left != freeWidth) box = null
    freeWidth = area.right - area.left
    if (frame.changed || wanted == 0) wanted = popup.widthOf(ink, frame.message, list.head())
    val last = box
    val row = ink.style.rowHeight
    val fit = CompletionBox.fit(
      CompletionSpace(
        wordX = dp(word.left), lineTop = dp(word.top), lineBottom = dp(word.bottom),
        left = dp(area.left), top = dp(area.top), right = dp(area.right), bottom = dp(area.bottom),
        rowHeight = dp(row), width = dp(wanted), labelInset = dp(SuggestionRow.labelInset(ink)),
        rows = if (frame.message == null) frame.count else 1,
        side = last?.side ?: CompletionSide.Unplaced, lastWidth = last?.width ?: 0.0,
      ),
    )
    if (fit.height == 0.0) return false
    box = fit
    val width = px(fit.width)
    val height = fit.rows * row
    val left = px(fit.x)
    val below = fit.side == CompletionSide.Below
    // The edge at the line is on a whole pixel, and the rows count from there.
    val top = if (below) px(fit.y) else px(fit.y + fit.height) - height
    val enters = frame.enters || panel !== popup
    popup.placing {
      attach(root, popup)
      if (frame.opens) popup.open(ink)
      popup.show(frame, look, nameOf(frame, look), width, height)
      popup.placeAt(left - popup.edge, top - popup.edge)
      if (enters) {
        popup.growFrom(word.left - left + popup.edge, if (below) 0f else (height + 2 * popup.edge).toFloat())
        popup.enter()
      }
    }
    return true
  }

  private fun showStrip(root: ViewGroup, frame: SuggestionFrame, ink: SuggestionInk): Boolean {
    val look = look ?: return false
    val strip = strip ?: SuggestionStrip(editor.context, this).also { strip = it }
    val bars = edges(root)
    val enters = frame.enters || panel !== strip
    dropRide()
    strip.placing {
      attach(root, strip)
      if (frame.opens) strip.open(ink)
      strip.show(frame, look, nameOf(frame, look), widthIn(root), bars.left - root.paddingLeft, bars.right - root.paddingRight)
      if (enters) strip.enter()
    }
    placeStrip()
    return true
  }

  private fun nameOf(frame: SuggestionFrame, look: SuggestionLook) = if (frame.message == null) look.labels.count(frame.count) else ""

  // On the keyboard and the app's bar, or over the navigation bar. A move of the keyboard lays nothing out.
  private fun placeStrip() {
    val strip = strip ?: return
    val root = strip.parent as? ViewGroup ?: return
    if (strip.visibility != View.VISIBLE) return
    strip.placing { strip.size(widthIn(root)) }
    strip.placeAt(root.paddingLeft, area(root, host.keyboardOffset).bottom - strip.height)
  }

  private fun area(root: View, offset: Int): SuggestionArea {
    root.getLocationInWindow(spot)
    return SuggestionLayout.freeArea(root.width, root.height, edges(root), host.keyboard, offset, pan = -spot[1])
  }

  // The root of a plain dialog has a padding, and cuts there what is in it.
  private fun edges(root: View): Insets =
    Insets.max(editor.windowBars(), Insets.of(root.paddingLeft, root.paddingTop, root.paddingRight, root.paddingBottom))

  private fun widthIn(root: View): Int = root.width - root.paddingLeft - root.paddingRight

  // One panel at a time is in the root, in front of everything there.
  private fun attach(root: ViewGroup, next: SuggestionPanel) {
    val last = panel
    if (last !== next) {
      last?.vanish()
      last?.let { (it.parent as? ViewGroup)?.removeView(it) }
      panel = next
    }
    if (next.parent !== root) {
      (next.parent as? ViewGroup)?.removeView(next)
      root.addView(next, FrameLayout.LayoutParams(0, 0, Gravity.TOP or Gravity.LEFT))
    }
    next.visibility = View.VISIBLE
  }

  override fun stays() {
    strip?.hold()
  }

  override fun close(done: () -> Unit) {
    val panel = panel ?: return done()
    val bar = editor.windowBars().bottom
    if (panel === strip && host.keyboard.rest <= bar && host.keyboard.now > bar) {
      ridesFrom = host.keyboard.now
      rideEnds = done
      handler.postDelayed(endRide, LONGEST_RIDE_MS)
    } else {
      panel.leave(done)
    }
  }

  private fun rideOver() {
    val done = rideEnds
    dropRide()
    done?.invoke()
  }

  private fun dropRide() {
    handler.removeCallbacks(endRide)
    ridesFrom = 0
    rideEnds = null
  }

  override fun vanish() {
    dropRide()
    panel?.vanish()
  }

  override fun say(text: String) {
    panel?.say(text)
  }

  override fun post(delayMillis: Long, task: Runnable) {
    handler.postDelayed(task, delayMillis)
  }

  override fun cancel(task: Runnable) = handler.removeCallbacks(task)

  override val open: Boolean get() = list.open && controller.phase == Phase.Open

  override fun rowAt(index: Int): CompletionRow? = list.rowAt(index)

  override fun accept(id: Int): Boolean = open && host.accept(id)

  override fun hover(index: Int) = controller.hover(index)

  override fun pointerDown(mouse: Boolean) = list.pointerDown(mouse)

  override fun tapTaken(x: Float, y: Float) = host.tapTaken(x, y)

  private fun dp(px: Number): Double = px.toDouble() / density

  private fun px(dp: Double): Int = (dp * density).roundToInt()

  private companion object {
    // Longer than the system moves a keyboard, for one whose end is never told.
    const val LONGEST_RIDE_MS = 1000L
  }
}

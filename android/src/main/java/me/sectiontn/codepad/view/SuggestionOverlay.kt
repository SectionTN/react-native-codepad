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
import me.sectiontn.codepad.core.SnippetState
import me.sectiontn.codepad.view.SuggestionController.Phase
import kotlin.math.roundToInt

/** The suggestions and the bar of a snippet, in the root of the editor's window: over everything, and never with the focus. */
internal class SuggestionOverlay(private val editor: View, private val list: CompletionController, private val host: Host) :
  SuggestionController.Screen, SuggestionPanel.Host, SnippetBar.Host {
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

    val snippet: SnippetState

    /** Scrolls and lays out what the next draw would, so the word is where it will be drawn. False in the middle of a batch. */
    fun settle(): Boolean

    fun wordInView(): Boolean

    /** The word in px of the window's root: its left edge and all the rows it is on. */
    fun wordBox(start: Int, end: Int, out: RectF)

    fun accept(id: Int): Boolean

    /** Selects the next stop of the snippet. False without one. */
    fun nextStop(): Boolean

    /** What [room] says is another, since a snippet began or ended. */
    fun roomChanged()

    /** A tap at this place of the window's root took an item, or ended a snippet. */
    fun tapTaken(x: Float, y: Float)

    /** Whether one there now is the second half of that one. */
    fun tapRepeats(x: Float, y: Float): Boolean
  }

  private val controller = SuggestionController(list, this)
  private val handler = Handler(Looper.getMainLooper())
  private val density = editor.resources.displayMetrics.density
  private val back = BackCloser(editor) { list.key(CompletionKey.Escape) }
  private var popup: SuggestionPopup? = null
  private var strip: SuggestionStrip? = null

  // The panel in the root, which shows while the phase is not gone.
  private var panel: SuggestionPanel? = null

  // The chip on the keyboard while a snippet goes on, under any list. Made when it first shows.
  private var bar: SnippetBar? = null
  private var inSnippet = false
  private var ink: SuggestionInk? = null
  private var lookNow: SuggestionLook? = null

  // The box of the last frame while a popup is open, for the free width it was made in.
  private var box: CompletionBox? = null
  private var freeWidth = 0
  private var wanted = 0
  private val word = RectF()
  private val spot = IntArray(2)

  // What leaves with the keyboard, what that took when it began to, and what to do at the end.
  private var rides: StripSlider? = null
  private var ridesFrom = 0
  private var rideEnds: (() -> Unit)? = null
  private val endRide = Runnable { rideOver() }

  // Before the draw, so the list is in the frame of its letter and moves with the text.
  private var watched: ViewTreeObserver? = null
  private val beforeDraw = ViewTreeObserver.OnPreDrawListener {
    // Before the caret is brought into view, so the text moves once.
    if (inSnippet != host.snippet.active) {
      inSnippet = !inSnippet
      host.roomChanged()
    }
    val stood = stripShows
    if (host.settle()) controller.draw()
    drawBar(stood)
    placeStrip()
    back.listen(takesBack)
    if (!busy) unwatch()
    true
  }

  private val stripShows: Boolean get() = panel != null && panel === strip && controller.phase != Phase.Gone

  private val busy: Boolean get() = list.open || controller.phase != Phase.Gone || host.snippet.active || bar?.shows == true

  /** The list in the window's root, for the instrumented tests. */
  val view: View? get() = panel

  /** The bar of a snippet there, for the same. */
  val snippetBar: View? get() = bar

  /** Back closes the open list. With a keyboard up the system takes it for the keyboard, and the list goes with that. */
  val takesBack: Boolean get() = open && !host.keyboard.shown

  /** The rows Page Up and Page Down move by, 0 for a strip, which has no highlight. */
  val pageRows: Int get() = if (open && panel === popup) box?.rows ?: 0 else 0

  fun keyMoves() = controller.keyMoves()

  fun fontChanged() = controller.fontChanged()

  /** The room in px for a strip, which any letter can bring. With a popup only the bar of a snippet needs it. */
  fun room(): Int {
    val display = host.config.display
    if (display == CompletionDisplay.App || (display == CompletionDisplay.Popup && !host.snippet.active)) return 0
    val height = styleNow().stripHeight
    return if (display == CompletionDisplay.Strip) height else KeyboardInset.roomOnKeyboard(host.keyboard, editor.windowBars().bottom, height, density)
  }

  /** In the frame in which the keyboard moved. */
  fun keyboardChanged(before: Keyboard) {
    val bar = editor.windowBars().bottom
    fun up(keyboard: Keyboard) = keyboard.shown || keyboard.rest > bar
    if (list.open && up(before) && !up(host.keyboard)) list.hide()
    placeStrip()
    // A popup may have to make room for it, and the bar of a snippet comes and goes with it.
    if (!stripShows) wake()
    val slider = rides ?: return
    val share = SuggestionLayout.shareLeft(host.keyboard, bar, ridesFrom)
    if (share > 0f && host.keyboard.rest <= bar) slider.sink(share) else rideOver()
  }

  /** The editor leaves its window, or draws no list any more. */
  fun stop() {
    controller.stop()
    unwatch()
    back.listen(false)
    dropRide()
    bar?.vanish()
    inSnippet = false
    val gone = listOfNotNull(panel, bar)
    if (gone.isEmpty()) return
    panel = null
    popup = null
    strip = null
    bar = null
    // The root may be walking its children right now, so it lets go of these after that.
    handler.post { for (one in gone) (one.parent as? ViewGroup)?.removeView(one) }
  }

  override fun wake() {
    if (!busy || !editor.isAttachedToWindow) return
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

  // What the chip of a snippet says, null without one.
  private fun chip(stripOpen: Boolean): SnippetChip? {
    if (!host.snippet.active) return null
    val display = host.config.display
    // An app that asked for a strip has it on a keyboard that pans the window too.
    val stands = if (display == CompletionDisplay.Strip) KeyboardInset.hasKeys(host.keyboard, editor.windowBars().bottom, density) else docked()
    return snippetChip(host.snippet, display, stands, stripOpen)
  }

  override val chipWaits: Boolean get() = look != null && chip(stripOpen = false) != null

  // stood: the chips of a list were on the screen until now, so the bar takes their place without a motion.
  private fun drawBar(stood: Boolean) {
    val stripOpen = stripShows && controller.phase == Phase.Open
    val says = chip(stripOpen)
    val look = look
    val root = editor.rootView as? ViewGroup
    when {
      says != null && look != null && root != null -> showBar(root, if (says == SnippetChip.Done) look.labels.done else look.labels.next, look, !stood)
      stripOpen -> bar?.vanish()
      else -> bar?.let { if (it.shows && !it.leaves && rides !== it.slider) leave(it, it.slider) { it.vanish() } }
    }
  }

  private fun showBar(root: ViewGroup, text: String, look: SuggestionLook, enters: Boolean) {
    val bar = bar ?: SnippetBar(editor.context, this).also { bar = it }
    val comes = !bar.shows || bar.leaves || rides === bar.slider
    if (rides === bar.slider) dropRide()
    val bars = edges(root)
    bar.placing {
      if (bar.parent !== root) {
        (bar.parent as? ViewGroup)?.removeView(bar)
        // Under the list, since a popup can reach down to it.
        root.addView(bar, panel?.let { root.indexOfChild(it) } ?: -1, FrameLayout.LayoutParams(0, 0, Gravity.TOP or Gravity.LEFT))
      }
      bar.visibility = View.VISIBLE
      bar.show(text, look.colors, styleNow(), widthIn(root), bars.left - root.paddingLeft, bars.right - root.paddingRight)
      if (comes) if (enters) bar.enter() else bar.stand()
    }
  }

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
    // The chip of a snippet stays free.
    val area = area(root, (if (docked()) host.keyboardOffset else 0) + if (chipWaits) ink.style.stripHeight else 0)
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
    val enters = (frame.enters || panel !== strip) && bar?.shows != true
    dropRide()
    strip.placing {
      attach(root, strip)
      if (frame.opens) strip.open(ink)
      strip.show(frame, look, nameOf(frame, look), widthIn(root), bars.left - root.paddingLeft, bars.right - root.paddingRight)
      if (enters) strip.enter() else if (frame.enters) strip.stand()
    }
    placeStrip()
    return true
  }

  private fun nameOf(frame: SuggestionFrame, look: SuggestionLook) = if (frame.message == null) look.labels.count(frame.count) else ""

  // On the keyboard and the app's bar, or over the navigation bar. A move of the keyboard lays nothing out.
  private fun placeStrip() {
    strip?.let { place(it) }
    bar?.let { place(it) }
  }

  private fun <T> place(panel: T) where T : OverlayPanel, T : OnKeyboard {
    val root = panel.parent as? ViewGroup ?: return
    if (!panel.shows) return
    panel.placing { panel.size(widthIn(root)) }
    panel.placeAt(root.paddingLeft, area(root, host.keyboardOffset).bottom - panel.height)
  }

  private fun area(root: View, offset: Int): SuggestionArea {
    root.getLocationInWindow(spot)
    return SuggestionLayout.freeArea(root.width, root.height, edges(root), host.keyboard, offset, pan = -spot[1])
  }

  // The root of a plain dialog has a padding, and cuts there what is in it.
  private fun edges(root: View): Insets =
    Insets.max(editor.windowBars(), Insets.of(root.paddingLeft, root.paddingTop, root.paddingRight, root.paddingBottom))

  private fun widthIn(root: View): Int = root.width - root.paddingLeft - root.paddingRight

  // One list at a time is in the root, in front of everything there.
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
    leave(panel, (panel as? OnKeyboard)?.slider, done)
  }

  // What stands on a keyboard that goes down goes with it.
  private fun leave(panel: OverlayPanel, slider: StripSlider?, done: () -> Unit) {
    val bar = editor.windowBars().bottom
    if (slider != null && host.keyboard.rest <= bar && host.keyboard.now > bar) {
      rides = slider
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
    rides = null
    rideEnds = null
  }

  override fun vanish() {
    if (rides === strip?.slider) dropRide()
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

  override fun tapRepeats(x: Float, y: Float): Boolean = host.tapRepeats(x, y)

  override fun next(): Boolean = host.nextStop()

  override val goesOn: Boolean get() = host.snippet.active

  private fun dp(px: Number): Double = px.toDouble() / density

  private fun px(dp: Double): Int = (dp * density).roundToInt()

  private companion object {
    // Longer than the system moves a keyboard, for one whose end is never told.
    const val LONGEST_RIDE_MS = 1000L
  }
}

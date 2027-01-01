package me.sectiontn.codepad.view

import android.animation.TimeInterpolator
import android.animation.ValueAnimator
import android.content.Context
import android.os.Build
import android.provider.Settings
import android.view.HapticFeedbackConstants
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.animation.PathInterpolator
import android.widget.FrameLayout
import androidx.core.view.ViewConfigurationCompat
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import me.sectiontn.codepad.core.CompletionRow
import kotlin.math.abs
import kotlin.math.roundToInt

/** What the popup and the strip share: a list that reuses its rows, every touch on it, and what a screen reader hears. */
internal abstract class SuggestionPanel(context: Context, protected val host: Host, private val chips: Boolean) : FrameLayout(context) {
  interface Host {
    /** An item can be taken now, and not from a list that only waits to leave. */
    val open: Boolean

    fun rowAt(index: Int): CompletionRow?

    /** False when nothing was taken. */
    fun accept(id: Int): Boolean

    /** A mouse moved over the row at [index]. */
    fun hover(index: Int)

    fun pointerDown(mouse: Boolean)

    /** A tap at this place of the panel's parent took an item. */
    fun tapTaken(x: Float, y: Float)
  }

  protected val list = FadingList(context)
  protected val manager = LinearLayoutManager(context, if (chips) RecyclerView.HORIZONTAL else RecyclerView.VERTICAL, false)
  protected var ink: SuggestionInk? = null
    private set
  protected var look: SuggestionLook? = null
    private set
  private var count = 0
  protected var selected = -1
    private set
  private var message: String? = null
  private var pressed = -1
  private var adapter = Adapter()

  // Says its text when it changes and never takes the focus of the screen reader. It is behind the rows and draws nothing.
  private val status = View(context)

  // Where the mouse was last on the screen, so that one that rests while the rows move under it does nothing.
  private var mouseX = Float.NaN
  private var mouseY = Float.NaN

  // The overlay lays the panel out itself, before the frame is drawn.
  private var placing = false
  private var ending: Runnable? = null

  private val cover = SuggestionCover(context)
  private var upX = 0f
  private var upY = 0f

  private val press = SuggestionPress(
    ViewConfiguration.get(context).scaledTouchSlop.toFloat(),
    object : SuggestionPress.Host {
      override fun post(delayMillis: Long, task: Runnable) {
        postDelayed(task, delayMillis)
      }

      override fun cancel(task: Runnable) {
        removeCallbacks(task)
      }

      override fun showPressed(id: Int) {
        pressed = id
        repaint()
      }

      override fun accept(id: Int) {
        if (!host.accept(id)) return
        performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
        val root = parent as? ViewGroup ?: return
        host.tapTaken(x + upX, y + upY)
        cover.show(root, x + upX, y + upY, above = z)
      }
    },
  )

  init {
    layoutDirection = LAYOUT_DIRECTION_LTR
    // The editor keeps the focus, and with it the keyboard.
    descendantFocusability = FOCUS_BLOCK_DESCENDANTS
    visibility = GONE
    status.accessibilityLiveRegion = ACCESSIBILITY_LIVE_REGION_POLITE
    addView(status, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    list.layoutManager = manager
    list.adapter = adapter
    list.itemAnimator = null
    // A row that comes back is bound again, so it never shows a highlight or a press that is over.
    list.setItemViewCacheSize(0)
    manager.isItemPrefetchEnabled = false
    list.setHasFixedSize(true)
    list.isNestedScrollingEnabled = false
    list.isSaveEnabled = false
    list.addOnScrollListener(object : RecyclerView.OnScrollListener() {
      override fun onScrolled(recyclerView: RecyclerView, dx: Int, dy: Int) {
        if (dx != 0 || dy != 0) press.cancel()
      }
    })
  }

  /** The row under a point of the panel. */
  protected abstract fun rowUnder(x: Float, y: Float): SuggestionRow?

  /** How far from an edge a row has to end to be clear of what fades there. */
  protected abstract fun fadeLength(): Int

  /** The widest a chip gets. */
  protected open val mostChip: Int get() = Int.MAX_VALUE

  /** Another list takes its sizes. */
  fun open(ink: SuggestionInk) {
    press.cancel()
    list.suppressLayout(false)
    mouseX = Float.NaN
    mouseY = Float.NaN
    if (ink === this.ink) return
    this.ink = ink
    // Rows made for other sizes go.
    adapter = Adapter()
    list.adapter = adapter
    list.recycledViewPool.clear()
    styled(ink)
  }

  protected abstract fun styled(ink: SuggestionInk)

  /** Ends each scroll and lets none begin, until the next list. */
  fun hold() = list.suppressLayout(true)

  /** Takes the frame's rows. [name] is the list's name for a screen reader. */
  protected fun take(frame: SuggestionFrame, look: SuggestionLook, name: String) {
    if (frame.changed) {
      this.look = look
      count = frame.count
      selected = frame.selected
      message = frame.message
      if (frame.onlyHighlight) repaint() else adapter.notifyDataSetChanged()
      list.contentDescription = name.ifEmpty { null }
    }
    if (frame.fresh) {
      list.stopScroll()
      manager.scrollToPositionWithOffset(0, 0)
    }
  }

  /** Lays the panel out at this size without the window, which would do so a frame later. */
  fun lay(width: Int, height: Int) {
    val params = layoutParams
    if (params.width != width || params.height != height) {
      // How wide a chip can get depends on it.
      if (chips && params.width != width) adapter.notifyDataSetChanged()
      params.width = width
      params.height = height
      forceLayout()
    }
    if (!isLayoutRequested) return
    measure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY))
    layout(left, top, left + width, top + height)
    list.overScrollMode = if (before() > 0 || behind() > 0) OVER_SCROLL_IF_CONTENT_SCROLLS else OVER_SCROLL_NEVER
  }

  fun placeAt(x: Int, y: Int) {
    this.x = x.toFloat()
    this.y = y.toFloat()
  }

  /** What [block] changes is laid out by it too, so the window has nothing to lay out. */
  fun <T> placing(block: () -> T): T {
    placing = true
    try {
      return block()
    } finally {
      placing = false
    }
  }

  override fun requestLayout() {
    if (placing) forceLayout() else super.requestLayout()
  }

  fun say(text: String) {
    status.contentDescription = text.ifEmpty { null }
  }

  /** Moves in, from where it is when it was on its way out. */
  fun enter() {
    val leaves = ending != null
    cancelEnd()
    if (lessMotion()) rest() else moveIn(fromHere = leaves)
  }

  /** Moves out, then calls [done]. It takes the touches until then, also when nothing moves. */
  fun leave(done: () -> Unit) {
    cancelEnd()
    press.cancel()
    val end = Runnable {
      ending = null
      done()
    }
    ending = end
    if (lessMotion()) {
      hide()
      postDelayed(end, leaveMillis)
    } else {
      moveOut(end)
    }
  }

  /** Off the screen at once. */
  fun vanish() {
    cancelEnd()
    press.cancel()
    list.stopScroll()
    say("")
    placing { visibility = GONE }
    rest()
  }

  protected abstract val leaveMillis: Long

  protected abstract fun moveIn(fromHere: Boolean)

  protected abstract fun moveOut(end: Runnable)

  /** Cannot be seen any more, and is still there. */
  protected abstract fun hide()

  /** Ends a motion and looks as an open list does. */
  protected abstract fun rest()

  private fun cancelEnd() {
    ending?.let { removeCallbacks(it) }
    ending = null
  }

  // Whether the person turned animations off, read when a motion would start.
  protected fun lessMotion(): Boolean = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
    !ValueAnimator.areAnimatorsEnabled()
  } else {
    Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
  }

  // The rows that show take the highlight and the press as they are now.
  private fun repaint() {
    val look = look ?: return
    for (i in 0 until list.childCount) {
      val row = list.getChildAt(i) as SuggestionRow
      row.paint(look, list.getChildAdapterPosition(row) == selected, row.item >= 0 && row.item == pressed)
    }
  }

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    val mouse = event.isFromSource(InputDevice.SOURCE_MOUSE)
    val index = event.actionIndex
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        parent?.requestDisallowInterceptTouchEvent(true)
        host.pointerDown(mouse)
        // A finger that stops a fling takes nothing, and neither does the right button of a mouse.
        val takes = host.open && list.scrollState == RecyclerView.SCROLL_STATE_IDLE && event.buttonState and OTHER_BUTTONS == 0
        val id = if (takes) rowUnder(event.x, event.y)?.item ?: -1 else -1
        press.down(event.getPointerId(0), id, event.x, event.y, mouse)
      }
      MotionEvent.ACTION_MOVE -> for (i in 0 until event.pointerCount) press.move(event.getPointerId(i), event.getX(i), event.getY(i))
      MotionEvent.ACTION_CANCEL -> press.cancel()
    }
    // The list scrolls first, and a scroll ends the press.
    super.dispatchTouchEvent(event)
    if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_POINTER_UP) {
      upX = event.getX(index)
      upY = event.getY(index)
      press.up(event.getPointerId(index))
    }
    return true
  }

  override fun dispatchHoverEvent(event: MotionEvent): Boolean {
    if (event.isFromSource(InputDevice.SOURCE_MOUSE)) {
      val moved = !mouseX.isNaN() && (event.rawX != mouseX || event.rawY != mouseY)
      mouseX = event.rawX
      mouseY = event.rawY
      if (moved && !chips && event.actionMasked != MotionEvent.ACTION_HOVER_EXIT) {
        rowUnder(event.x, event.y)?.takeIf { it.item >= 0 }?.let { host.hover(list.getChildAdapterPosition(it)) }
      }
    }
    super.dispatchHoverEvent(event)
    return true
  }

  // The wheel scrolls the list and never what is under it, also at the ends of the list.
  override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
    if (!event.isFromSource(InputDevice.SOURCE_CLASS_POINTER)) return super.dispatchGenericMotionEvent(event)
    when {
      event.actionMasked != MotionEvent.ACTION_SCROLL -> super.dispatchGenericMotionEvent(event)
      chips -> wheelSideways(event)
      // Not by its place: Android 14 takes the x of a wheel for its y too, and would miss the list.
      else -> list.onGenericMotionEvent(event)
    }
    return true
  }

  // One that turns up or down moves the chips too.
  private fun wheelSideways(event: MotionEvent) {
    val config = ViewConfiguration.get(context)
    val x = event.getAxisValue(MotionEvent.AXIS_HSCROLL) * ViewConfigurationCompat.getScaledHorizontalScrollFactor(config, context)
    val y = -event.getAxisValue(MotionEvent.AXIS_VSCROLL) * ViewConfigurationCompat.getScaledVerticalScrollFactor(config, context)
    list.scrollBy((if (abs(x) > abs(y)) x else y).roundToInt(), 0)
  }

  // How much of the list is in front of what shows and behind it, up to the length of a fade.
  private fun before(): Int {
    val first = list.getChildAt(0) ?: return 0
    if (manager.getPosition(first) > 0) return fadeLength()
    return -if (chips) manager.getDecoratedLeft(first) else manager.getDecoratedTop(first)
  }

  private fun behind(): Int {
    val last = list.getChildAt(list.childCount - 1) ?: return 0
    if (manager.getPosition(last) < adapter.itemCount - 1) return fadeLength()
    return if (chips) manager.getDecoratedRight(last) - list.width else manager.getDecoratedBottom(last) - list.height
  }

  // The highlighted row never fades.
  private fun fade(hidden: Int, start: Boolean): Float {
    val length = fadeLength()
    if (hidden <= 0 || length == 0) return 0f
    val row = if (selected >= 0) manager.findViewByPosition(selected) else null
    if (row != null && (if (start) row.top < length else row.bottom > list.height - length)) return 0f
    return minOf(1f, hidden.toFloat() / length)
  }

  protected inner class FadingList(context: Context) : RecyclerView(context) {
    override fun getTopFadingEdgeStrength(): Float = fade(before(), start = true)
    override fun getBottomFadingEdgeStrength(): Float = fade(behind(), start = false)
    override fun getLeftFadingEdgeStrength(): Float = fade(before(), start = true)
    override fun getRightFadingEdgeStrength(): Float = fade(behind(), start = false)
  }

  private class Holder(view: View) : RecyclerView.ViewHolder(view)

  private inner class Adapter : RecyclerView.Adapter<Holder>() {
    init {
      setHasStableIds(true)
    }

    override fun getItemCount(): Int = if (message != null) 1 else count

    override fun getItemId(position: Int): Long = if (message != null) Long.MIN_VALUE else host.rowAt(position)?.id?.toLong() ?: RecyclerView.NO_ID

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): Holder {
      val row = SuggestionRow(context, ink!!, chips, host::accept)
      val fill = ViewGroup.LayoutParams.MATCH_PARENT
      val wrap = ViewGroup.LayoutParams.WRAP_CONTENT
      row.layoutParams = RecyclerView.LayoutParams(if (chips) wrap else fill, wrap)
      return Holder(row)
    }

    override fun onBindViewHolder(holder: Holder, position: Int) {
      val view = holder.itemView as SuggestionRow
      val look = look ?: return
      view.mostWidth = mostChip
      val text = message
      val row = if (text == null) host.rowAt(position) else null
      if (row != null) view.show(row, look, position == selected, row.id == pressed) else view.showMessage(text ?: "", look)
    }
  }

  protected companion object {
    private const val OTHER_BUTTONS = MotionEvent.BUTTON_SECONDARY or MotionEvent.BUTTON_TERTIARY

    /** As the web's ease-out. */
    val EASE_OUT: TimeInterpolator = PathInterpolator(0f, 0f, 0.58f, 1f)
  }
}

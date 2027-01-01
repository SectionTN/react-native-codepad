package me.sectiontn.codepad.view

import android.animation.TimeInterpolator
import android.animation.ValueAnimator
import android.content.Context
import android.os.Build
import android.provider.Settings
import android.view.MotionEvent
import android.view.animation.PathInterpolator
import android.widget.FrameLayout

/** What stands in the root of the window and is laid out by its overlay: the list, and the bar of a snippet. */
internal abstract class OverlayPanel(context: Context) : FrameLayout(context) {
  // The overlay lays the panel out itself, before the frame is drawn.
  private var placing = false
  private var ending: Runnable? = null

  init {
    layoutDirection = LAYOUT_DIRECTION_LTR
    // The editor keeps the focus, and with it the keyboard.
    descendantFocusability = FOCUS_BLOCK_DESCENDANTS
    visibility = GONE
  }

  /** On the screen, also while it moves out. */
  val shows: Boolean get() = visibility == VISIBLE

  val leaves: Boolean get() = ending != null

  /** Lays the panel out at this size without the window, which would do so a frame later. */
  open fun lay(width: Int, height: Int) {
    val params = layoutParams
    if (params.width != width || params.height != height) {
      params.width = width
      params.height = height
      forceLayout()
    }
    if (!isLayoutRequested) return
    measure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY))
    layout(left, top, left + width, top + height)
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

  /** Moves in, from where it is when it was on its way out. */
  fun enter() {
    val fromHere = leaves
    cancelEnd()
    if (lessMotion()) rest() else moveIn(fromHere)
  }

  /** Is there at once, where something like it stood until now. */
  fun stand() {
    cancelEnd()
    rest()
  }

  /** Moves out, then calls [done]. It takes the touches until then, also when nothing moves. */
  fun leave(done: () -> Unit) {
    cancelEnd()
    dropPress()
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
  open fun vanish() {
    cancelEnd()
    dropPress()
    placing { visibility = GONE }
    rest()
  }

  /** The press under way takes nothing any more. */
  protected abstract fun dropPress()

  protected abstract val leaveMillis: Long

  protected abstract fun moveIn(fromHere: Boolean)

  protected abstract fun moveOut(end: Runnable)

  /** Cannot be seen any more, and is still there. */
  protected abstract fun hide()

  /** Ends a motion and looks as an open one does. */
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

  companion object {
    /** The buttons of a mouse that take nothing. */
    const val OTHER_BUTTONS = MotionEvent.BUTTON_SECONDARY or MotionEvent.BUTTON_TERTIARY

    /** As the web's ease-out. */
    val EASE_OUT: TimeInterpolator = PathInterpolator(0f, 0f, 0.58f, 1f)
  }
}

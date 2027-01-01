package me.sectiontn.codepad.view

import android.content.Context
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.widget.FrameLayout
import kotlin.math.roundToInt

/** Lies over the place of a tap that took a row. The second half of a double tap can come when the list is gone, or open again. */
internal class SuggestionCover(context: Context) : View(context) {
  private val side = (2 * REACH_DP * resources.displayMetrics.density).roundToInt()
  private val end = Runnable { leave() }

  init {
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
  }

  /** Covers the place around ([x], [y]) of [root], in front of a list that opens there meanwhile. */
  fun show(root: ViewGroup, x: Float, y: Float, above: Float) {
    leave()
    translationZ = above + 1
    val params = FrameLayout.LayoutParams(side, side, Gravity.TOP or Gravity.LEFT)
    params.leftMargin = (x - side / 2f).roundToInt() - root.paddingLeft
    params.topMargin = (y - side / 2f).roundToInt() - root.paddingTop
    root.addView(this, params)
    postDelayed(end, ViewConfiguration.getDoubleTapTimeout().toLong())
  }

  fun leave() {
    removeCallbacks(end)
    (parent as? ViewGroup)?.removeView(this)
  }

  override fun onTouchEvent(event: MotionEvent): Boolean = true

  private companion object {
    // Half of the smallest place a finger needs. The editor hears of the tap and ignores a second one from further away.
    const val REACH_DP = 24
  }
}

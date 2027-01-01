package me.sectiontn.codepad.view

import android.content.Context
import android.view.View
import android.widget.FrameLayout
import kotlin.math.roundToInt

/**
 * What stands on top of the keyboard and slides in from under it: the chips of a list, or the one of a snippet. The
 * panel around it cuts it, so it never shows over the app's own bar under it.
 */
internal class StripSlider(context: Context, content: View) : FrameLayout(context) {
  private val line = View(context)

  init {
    val fill = LayoutParams.MATCH_PARENT
    addView(content, LayoutParams(fill, fill))
    addView(line, LayoutParams(fill, maxOf(1, resources.displayMetrics.density.roundToInt())))
  }

  fun paint(colors: PopupColors) {
    setBackgroundColor(colors.background)
    line.setBackgroundColor(colors.border)
  }

  /** Leaves with the keyboard: only [share] of it still shows. */
  fun sink(share: Float) {
    animate().cancel()
    translationY = (1 - share) * height
  }

  fun moveIn(fromHere: Boolean) {
    if (!fromHere) translationY = height.toFloat()
    animate().translationY(0f).setDuration(SLIDE_MS).setInterpolator(OverlayPanel.EASE_OUT).start()
  }

  fun moveOut(end: Runnable) {
    animate().cancel()
    animate().translationY(height.toFloat()).setDuration(SLIDE_MS).setInterpolator(OverlayPanel.EASE_OUT).withEndAction(end).start()
  }

  fun hide() = sink(0f)

  fun rest() = sink(1f)

  companion object {
    const val SLIDE_MS = 160L

    /** From a chip to the top of the strip, and from the outer ones to its sides, in dp. */
    const val CHIP_TOP = 5
    const val EDGE = 10

    /** In front of a raised view of the app, in dp. */
    const val ELEVATION = 8f
  }
}

/** A panel that stands on the keyboard. */
internal interface OnKeyboard {
  val slider: StripSlider

  /** As wide as the window, also while it leaves. */
  fun size(width: Int)
}

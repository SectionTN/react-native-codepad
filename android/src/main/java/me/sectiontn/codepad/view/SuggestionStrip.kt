package me.sectiontn.codepad.view

import android.content.Context
import android.graphics.Rect
import android.view.View
import android.widget.FrameLayout
import androidx.recyclerview.widget.RecyclerView

/** The list on top of the keyboard: one row of chips that scrolls sideways. */
internal class SuggestionStrip(context: Context, host: Host) : SuggestionPanel(context, host, chips = true) {
  // Slides inside the panel, which cuts it, so the strip never shows over the app's own bar under it.
  private val slider = FrameLayout(context)
  private val line = View(context)

  // What a cutout takes at the sides. The strip fills it, and its chips start behind it.
  private var cutLeft = 0
  private var cutRight = 0

  init {
    // In front of a raised view of the app, with no shadow of its own.
    outlineProvider = null
    list.isHorizontalFadingEdgeEnabled = true
    list.addItemDecoration(object : RecyclerView.ItemDecoration() {
      override fun getItemOffsets(out: Rect, view: View, parent: RecyclerView, state: RecyclerView.State) {
        val ink = ink ?: return
        val position = parent.getChildAdapterPosition(view)
        val left = if (position == 0) ink.dp(EDGE) + cutLeft else ink.dp(CHIP_SPACE)
        val right = if (position == state.itemCount - 1) ink.dp(EDGE) + cutRight else 0
        out.set(left, ink.dp(CHIP_TOP), right, 0)
      }
    })
    val fill = LayoutParams.MATCH_PARENT
    slider.addView(list, LayoutParams(fill, fill))
    slider.addView(line, LayoutParams(fill, 1))
    addView(slider, LayoutParams(fill, fill))
  }

  override fun styled(ink: SuggestionInk) {
    elevation = ink.density * ELEVATION
    line.layoutParams = LayoutParams(LayoutParams.MATCH_PARENT, maxOf(1, ink.dp(1)))
    list.setFadingEdgeLength(fadeLength())
  }

  override fun fadeLength(): Int = ink?.dp(FADE) ?: 0

  override val mostChip: Int get() = ink?.let { minOf(it.dp(MAX_CHIP), width - 2 * it.dp(EDGE) - cutLeft - cutRight) } ?: 0

  // The space above and below a chip counts for it.
  override fun rowUnder(x: Float, y: Float): SuggestionRow? = list.findChildViewUnder(x, height / 2f) as? SuggestionRow

  /** Draws the chips over [width] px, of which a cutout takes [cutLeft] and [cutRight]. */
  fun show(frame: SuggestionFrame, look: SuggestionLook, name: String, width: Int, cutLeft: Int, cutRight: Int) {
    if (look !== this.look) {
      slider.setBackgroundColor(look.colors.background)
      line.setBackgroundColor(look.colors.border)
    }
    if (cutLeft != this.cutLeft || cutRight != this.cutRight) {
      this.cutLeft = cutLeft
      this.cutRight = cutRight
      list.invalidateItemDecorations()
    }
    take(frame, look, name)
    size(width)
  }

  /** As wide as the window, also while it stays after the last match. */
  fun size(width: Int) = lay(width, ink?.style?.stripHeight ?: 0)

  /** Leaves with the keyboard: only [share] of it still shows. */
  fun sink(share: Float) {
    slider.animate().cancel()
    slider.translationY = (1 - share) * height
  }

  override val leaveMillis: Long get() = SLIDE_MS

  override fun moveIn(fromHere: Boolean) {
    if (!fromHere) slider.translationY = height.toFloat()
    slider.animate().translationY(0f).setDuration(SLIDE_MS).setInterpolator(EASE_OUT).start()
  }

  override fun moveOut(end: Runnable) {
    slider.animate().cancel()
    slider.animate().translationY(height.toFloat()).setDuration(SLIDE_MS).setInterpolator(EASE_OUT).withEndAction(end).start()
  }

  override fun hide() {
    slider.animate().cancel()
    slider.translationY = height.toFloat()
  }

  override fun rest() {
    slider.animate().cancel()
    slider.translationY = 0f
  }

  private companion object {
    const val SLIDE_MS = 160L
    const val CHIP_TOP = 5
    const val CHIP_SPACE = 6
    const val MAX_CHIP = 420
    const val EDGE = 10
    const val FADE = 24
    const val ELEVATION = 8f
  }
}

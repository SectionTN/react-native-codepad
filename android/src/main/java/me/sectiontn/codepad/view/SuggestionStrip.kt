package me.sectiontn.codepad.view

import android.content.Context
import android.graphics.Rect
import android.view.View
import androidx.recyclerview.widget.RecyclerView

/** The list on top of the keyboard: one row of chips that scrolls sideways. */
internal class SuggestionStrip(context: Context, host: Host) : SuggestionPanel(context, host, chips = true), OnKeyboard {
  override val slider = StripSlider(context, list)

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
        val left = if (position == 0) ink.dp(StripSlider.EDGE) + cutLeft else ink.dp(CHIP_SPACE)
        val right = if (position == state.itemCount - 1) ink.dp(StripSlider.EDGE) + cutRight else 0
        out.set(left, ink.dp(StripSlider.CHIP_TOP), right, 0)
      }
    })
    val fill = LayoutParams.MATCH_PARENT
    addView(slider, LayoutParams(fill, fill))
  }

  override fun styled(ink: SuggestionInk) {
    elevation = ink.density * StripSlider.ELEVATION
    list.setFadingEdgeLength(fadeLength())
  }

  override fun fadeLength(): Int = ink?.dp(FADE) ?: 0

  override val mostChip: Int get() = ink?.let { minOf(it.dp(MAX_CHIP), width - 2 * it.dp(StripSlider.EDGE) - cutLeft - cutRight) } ?: 0

  // The space above and below a chip counts for it.
  override fun rowUnder(x: Float, y: Float): SuggestionRow? = list.findChildViewUnder(x, height / 2f) as? SuggestionRow

  /** Draws the chips over [width] px, of which a cutout takes [cutLeft] and [cutRight]. */
  fun show(frame: SuggestionFrame, look: SuggestionLook, name: String, width: Int, cutLeft: Int, cutRight: Int) {
    if (look !== this.look) slider.paint(look.colors)
    if (cutLeft != this.cutLeft || cutRight != this.cutRight) {
      this.cutLeft = cutLeft
      this.cutRight = cutRight
      list.invalidateItemDecorations()
    }
    take(frame, look, name)
    size(width)
  }

  override fun size(width: Int) = lay(width, ink?.style?.stripHeight ?: 0)

  override val leaveMillis: Long get() = StripSlider.SLIDE_MS

  override fun moveIn(fromHere: Boolean) = slider.moveIn(fromHere)

  override fun moveOut(end: Runnable) = slider.moveOut(end)

  override fun hide() = slider.hide()

  override fun rest() = slider.rest()

  private companion object {
    const val CHIP_SPACE = 6
    const val MAX_CHIP = 420
    const val FADE = 24
  }
}

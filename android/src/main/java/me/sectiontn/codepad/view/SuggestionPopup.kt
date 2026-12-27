package me.sectiontn.codepad.view

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Outline
import android.graphics.drawable.GradientDrawable
import android.view.View
import android.view.ViewOutlineProvider
import androidx.recyclerview.widget.RecyclerView
import me.sectiontn.codepad.core.CompletionRow

/** The list at the word: rows with a highlight, below or above its line. */
internal class SuggestionPopup(context: Context, host: Host) : SuggestionPanel(context, host, chips = false) {
  private val ground = GradientDrawable()

  /** The edge around the rows, outside the box the core gives. */
  var edge = 1
    private set

  // Where the highlight is drawn, in px from the top of the first row.
  private var lightAt = 0f
  private var lit = -1
  private var glide: ValueAnimator? = null
  private var rowsHeight = 0

  init {
    background = ground
    list.isVerticalFadingEdgeEnabled = true
    list.clipToOutline = true
    // Behind the rows, whose texts change their colors at once while it glides.
    list.addItemDecoration(object : RecyclerView.ItemDecoration() {
      override fun onDraw(canvas: Canvas, parent: RecyclerView, state: RecyclerView.State) {
        val ink = ink ?: return
        if (lit < 0) return
        ink.fill.color = look?.colors?.selected ?: return
        val top = lightAt - scrolled()
        canvas.drawRect(0f, top, list.width.toFloat(), top + ink.style.rowHeight, ink.fill)
      }
    })
    addView(list, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  override fun styled(ink: SuggestionInk) {
    edge = maxOf(1, ink.dp(1))
    val round = ink.dp(ROUND).toFloat()
    ground.cornerRadius = round
    elevation = ink.density * ELEVATION
    setPadding(edge, edge, edge, edge)
    list.setFadingEdgeLength(fadeLength())
    list.outlineProvider = object : ViewOutlineProvider() {
      override fun getOutline(view: View, outline: Outline) = outline.setRoundRect(0, 0, view.width, view.height, round - edge)
    }
  }

  // Half a row, so the letters of the last one can still be read.
  override fun fadeLength(): Int = (ink?.style?.rowHeight ?: 0) / 2

  override fun rowUnder(x: Float, y: Float): SuggestionRow? = list.findChildViewUnder(x - list.left, y - list.top) as? SuggestionRow

  /** What the first rows want in px, without the edge. */
  fun widthOf(ink: SuggestionInk, message: String?, head: List<CompletionRow>): Int {
    val end = ink.dp(SuggestionRow.ROW_END)
    val inset = SuggestionRow.labelInset(ink)
    if (message != null) return inset + ink.smallWidth(message) + end
    val gap = ink.dp(SuggestionRow.DETAIL_GAP)
    val widest = head.maxOfOrNull { ink.labelWidth(it.label) + if (it.detail.isEmpty()) 0 else gap + ink.smallWidth(it.detail) } ?: 0
    return inset + widest + end
  }

  /** Draws the rows in a box of this size without the edge. */
  fun show(frame: SuggestionFrame, look: SuggestionLook, name: String, width: Int, height: Int) {
    val ink = ink ?: return
    val row = ink.style.rowHeight
    val from = scrolled()
    if (look !== this.look) {
      ground.setColor(look.colors.background)
      ground.setStroke(edge, look.colors.border)
    }
    val before = selected
    take(frame, look, name)
    // A keyboard that comes up can cut the highlighted row away.
    val lower = !frame.opens && height < rowsHeight
    rowsHeight = height
    var to = if (frame.fresh) 0 else from
    if ((frame.follow || lower) && frame.selected >= 0) {
      to = SuggestionLayout.scrollToRow(to, frame.selected, if (frame.fresh) 0 else before, frame.count, row, height)
      if (frame.fresh || to != from) {
        list.stopScroll()
        manager.scrollToPositionWithOffset(to / row, -(to % row))
      }
    }
    lay(width + 2 * edge, height + 2 * edge)
    if (frame.changed || lower) {
      light(frame, scrolled = to != from)
      list.invalidate()
    }
  }

  // The highlight glides to a row next to it. It jumps to one that is not, and where all rows moved.
  private fun light(frame: SuggestionFrame, scrolled: Boolean) {
    val from = lit
    val to = frame.selected
    lit = to
    if (to == from && !frame.fresh && !scrolled) return
    glide?.cancel()
    glide = null
    val target = to * (ink?.style?.rowHeight ?: 0).toFloat()
    if (to >= 0 && !frame.fresh && !scrolled && SuggestionLayout.glides(from, to, frame.count) && !lessMotion()) {
      glide = ValueAnimator.ofFloat(lightAt, target).apply {
        duration = GLIDE_MS
        interpolator = EASE_OUT
        addUpdateListener {
          lightAt = it.animatedValue as Float
          list.invalidate()
        }
        start()
      }
    } else {
      lightAt = target
    }
  }

  // All rows have one height, so the first one tells how far the list is scrolled.
  private fun scrolled(): Int {
    val first = list.getChildAt(0) ?: return 0
    return manager.getPosition(first) * (ink?.style?.rowHeight ?: 0) - first.top
  }

  /** The word is at ([x], [y]) of the popup, which grows from there. */
  fun growFrom(x: Float, y: Float) {
    pivotX = x
    pivotY = y
  }

  override val leaveMillis: Long get() = CLOSE_MS

  override fun moveIn(fromHere: Boolean) {
    if (!fromHere) {
      alpha = 0f
      scaleX = SMALL
      scaleY = SMALL
    }
    animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(OPEN_MS).setInterpolator(EASE_OUT).start()
  }

  override fun moveOut(end: Runnable) {
    animate().cancel()
    animate().alpha(0f).setDuration(CLOSE_MS).setInterpolator(EASE_OUT).withEndAction(end).start()
  }

  override fun hide() {
    animate().cancel()
    alpha = 0f
  }

  override fun rest() {
    animate().cancel()
    glide?.cancel()
    alpha = 1f
    scaleX = 1f
    scaleY = 1f
  }

  private companion object {
    const val OPEN_MS = 120L
    const val CLOSE_MS = 80L
    const val GLIDE_MS = 90L
    const val SMALL = 0.96f
    const val ROUND = 8
    const val ELEVATION = 8f
  }
}

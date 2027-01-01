package me.sectiontn.codepad.view

import android.graphics.Canvas
import android.graphics.Paint
import kotlin.math.roundToInt
import me.sectiontn.codepad.core.Range
import me.sectiontn.codepad.core.SnippetStop
import me.sectiontn.codepad.layout.RangeRects
import me.sectiontn.codepad.layout.RowGeometry
import me.sectiontn.codepad.layout.RowMetrics

/** The colors of a stop's box, clear for a part it has not. An empty one is all line, so that it can be seen. */
internal object StopLook {
  // How much of the theme's foreground a box and the line around it have.
  private const val FILL = 0.09f
  private const val LINE = 0.35f

  fun fill(stop: SnippetStop, foreground: Int): Int = if (stop.last || stop.range.isEmpty) 0 else share(foreground, FILL)

  fun line(stop: SnippetStop, foreground: Int): Int =
    if (stop.current || stop.copy || stop.last || stop.range.isEmpty) share(foreground, LINE) else 0

  private fun share(color: Int, of: Float): Int = (((color ushr 24) * of).roundToInt() shl 24) or (color and 0xFFFFFF)
}

/** Paints the boxes behind the stops of a snippet, one on each row of a wrapped one. */
internal class SnippetPainter(private val density: Float) {
  private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
  private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }

  /** Draws the boxes that meet [window]. No box goes past [rowEnd], where a space at the end of a wrapped row hangs over. */
  fun draw(canvas: Canvas, stops: List<SnippetStop>, g: RowGeometry, m: RowMetrics, firstLine: Int, window: Range, rowEnd: Float, foreground: Int) {
    for (stop in stops) {
      val (start, end) = stop.range
      if (end < window.start || start > window.end) continue
      fill.color = StopLook.fill(stop, foreground)
      line.color = StopLook.line(stop, foreground)
      if (stop.range.isEmpty) {
        drawEmpty(canvas, g, m, start)
      } else {
        RangeRects.forEach(g, start, end, firstLine, padNewline = false) { left, top, right, _ ->
          box(canvas, m, left, top, minOf(right, rowEnd))
        }
      }
    }
  }

  private fun drawEmpty(canvas: Canvas, g: RowGeometry, m: RowMetrics, offset: Int) {
    val at = g.lineAt(offset)
    val column = offset - g.lineStart(at)
    if (g.rowCount(at) == 0) return
    g.rowSpans(at, column, column) { row, left, _ ->
      val x = g.originX + left
      val top = (g.lineTop(at) + row * g.rowHeight).toFloat()
      fill.color = line.color
      line.color = 0
      box(canvas, m, x, top, x)
    }
  }

  // A little larger than the letters, so that a selection leaves the line around it in view.
  private fun box(canvas: Canvas, m: RowMetrics, left: Float, rowTop: Float, right: Float) {
    val outside = maxOf(1, px(OUTSIDE_DP))
    val x = left.roundToInt() - outside.toFloat()
    val end = right.roundToInt() + outside.toFloat()
    val top = rowTop + maxOf(0, m.textTop - outside)
    val bottom = rowTop + minOf(m.rowHeight, m.textTop + m.fontHeight + outside)
    val round = minOf(ROUND_DP * density, (end - x) / 2)
    if (fill.color != 0) canvas.drawRoundRect(x, top, end, bottom, round, round, fill)
    if (line.color == 0) return
    line.strokeWidth = outside.toFloat()
    val half = line.strokeWidth / 2
    canvas.drawRoundRect(x + half, top + half, end - half, bottom - half, round - half, round - half, line)
  }

  private fun px(dp: Float): Int = (dp * density).roundToInt()

  private companion object {
    const val OUTSIDE_DP = 1f
    const val ROUND_DP = 3f
  }
}

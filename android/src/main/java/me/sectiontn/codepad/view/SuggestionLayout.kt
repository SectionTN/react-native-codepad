package me.sectiontn.codepad.view

import androidx.core.graphics.Insets
import kotlin.math.abs

/** The part of the window's root a list can use, in px. */
internal data class SuggestionArea(val left: Int, val top: Int, val right: Int, val bottom: Int)

/** The arithmetic of the list's views, kept pure so JUnit covers it. */
internal object SuggestionLayout {
  /** [bars] is what the system bars and a cutout take. [offset] is the app's bar at the bottom, [pan] what adjustPan moved. */
  fun freeArea(width: Int, height: Int, bars: Insets, keyboard: Keyboard, offset: Int, pan: Int): SuggestionArea = SuggestionArea(
    left = bars.left,
    top = pan + bars.top,
    right = width - bars.right,
    bottom = pan + height - maxOf(keyboard.now, bars.bottom) - offset,
  )

  /** How much of the strip still shows while a keyboard that took [from] leaves with it, 1 for all of it. */
  fun shareLeft(keyboard: Keyboard, bar: Int, from: Int): Float =
    if (from <= bar) 0f else ((keyboard.now - bar).toFloat() / (from - bar)).coerceIn(0f, 1f)

  /** The scroll nearest to [at] that shows [row] with one more on each side, so that the one that fades is another. */
  fun scrollToRow(at: Int, row: Int, from: Int, rows: Int, rowHeight: Int, height: Int): Int {
    val more = if (height >= 2 * rowHeight) rowHeight else 0
    val highest = maxOf(0, row * rowHeight - more)
    val lowest = (row + 1) * rowHeight + more - height
    // Where both do not fit, the side the highlight moves to counts.
    val to = if (row >= from) maxOf(minOf(at, highest), lowest) else minOf(maxOf(at, lowest), highest)
    return maxOf(0, minOf(to, rows * rowHeight - height))
  }

  /** The highlight glides to a row it can see from where it stands. Around the ends it jumps. */
  fun glides(from: Int, to: Int, count: Int): Boolean = from >= 0 && !(count > 2 && abs(to - from) == count - 1)
}

package me.sectiontn.codepad.view

import me.sectiontn.codepad.core.CompletionLabels
import me.sectiontn.codepad.core.CompletionRow
import me.sectiontn.codepad.core.Range
import kotlin.math.roundToInt

/** The sizes of the suggestion list in px. An open list keeps them unless the editor's font changes. */
internal data class SuggestionStyle(
  val labelSize: Float,
  /** Of the detail and of the letter in the badge. */
  val smallSize: Float,
  /** The side of the badge's square. */
  val badge: Int,
  val rowHeight: Int,
  val chipHeight: Int,
  /** The strip with the line on top and the space around its chips. */
  val stripHeight: Int,
) {
  companion object {
    private const val MIN_LABEL_DP = 12f

    // Times the font scale of the system, up to twice.
    private const val MAX_LABEL_DP = 20f
    private const val MAX_FONT_SCALE = 2f
    private const val LABEL_LINE = 1.4f
    private const val ROW_SPACE_DP = 8
    private const val CHIP_SPACE_DP = 4
    private const val STRIP_SPACE_DP = 10
    private const val ROW_DP = 28
    private const val CHIP_DP = 32

    // A row a finger can hit.
    private const val TOUCH_ROW_DP = 40

    fun of(fontSizeDp: Float, fontScale: Float, touch: Boolean, density: Float): SuggestionStyle {
      val label = fontSizeDp.coerceIn(MIN_LABEL_DP, maxOf(MIN_LABEL_DP, MAX_LABEL_DP * minOf(fontScale, MAX_FONT_SCALE)))
      val line = (label * LABEL_LINE).roundToInt()
      val chip = maxOf(CHIP_DP, line + CHIP_SPACE_DP)
      return SuggestionStyle(
        labelSize = label * density,
        smallSize = (label - 2) * density,
        badge = (maxOf(20, label.roundToInt() + 6) * density).roundToInt(),
        rowHeight = (maxOf(if (touch) TOUCH_ROW_DP else ROW_DP, line + ROW_SPACE_DP) * density).roundToInt(),
        chipHeight = (chip * density).roundToInt(),
        stripHeight = ((chip + STRIP_SPACE_DP) * density).roundToInt(),
      )
    }
  }
}

internal object SuggestionText {
  private const val JOINER = 0x200D
  private val FLAGS = 0x1F1E6..0x1F1FF
  private val SKIN_TONES = 0x1F3FB..0x1F3FF

  /** What a screen reader says for a row. */
  fun name(row: CompletionRow, labels: CompletionLabels): String =
    listOf(row.label, labels.kind(row.kind), row.detail).filter { it.isNotEmpty() }.joinToString(", ")

  /** The runs of [label] to draw as matched. [matched] holds UTF-16 offsets, and a run never ends inside a letter. */
  fun matchedRuns(label: String, matched: List<Int>): List<Range> {
    if (matched.isEmpty()) return emptyList()
    val at = matched.toHashSet()
    val runs = ArrayList<Range>()
    var start = 0
    while (start < label.length) {
      val end = letterEnd(label, start)
      if ((start until end).any { it in at }) {
        val last = runs.lastOrNull()
        if (last?.end == start) runs[runs.size - 1] = Range(last.start, end) else runs.add(Range(start, end))
      }
      start = end
    }
    return runs
  }

  // What a person reads as one letter: a character with its marks, an emoji made of several, a flag.
  private fun letterEnd(text: String, start: Int): Int {
    val first = text.codePointAt(start)
    var end = start + Character.charCount(first)
    fun next(at: Int): Int = if (at < text.length) text.codePointAt(at) else -1
    if (first in FLAGS && next(end) in FLAGS) return end + Character.charCount(next(end))
    while (end < text.length) {
      val point = next(end)
      end += when {
        isMark(point) -> Character.charCount(point)
        isMark(first) -> return end
        point in SKIN_TONES -> Character.charCount(point)
        point == JOINER && end + 1 < text.length && !isMark(next(end + 1)) -> 1 + Character.charCount(next(end + 1))
        else -> return end
      }
    }
    return end
  }

  private fun isMark(point: Int): Boolean = when (Character.getType(point).toByte()) {
    Character.NON_SPACING_MARK, Character.ENCLOSING_MARK, Character.COMBINING_SPACING_MARK -> true
    else -> false
  }
}

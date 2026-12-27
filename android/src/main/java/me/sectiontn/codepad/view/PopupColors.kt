package me.sectiontn.codepad.view

import me.sectiontn.codepad.core.CompletionKind

/** The colors of the suggestion list. JavaScript works them out, so the platforms draw the same. */
class PopupColors(
  val background: Int,
  val foreground: Int,
  /** The names on the highlighted row. */
  val selectedForeground: Int,
  val detail: Int,
  val selectedDetail: Int,
  val border: Int,
  val selected: Int,
  /** The typed letters in a label, drawn in bold. */
  val match: Int,
  val selectedMatch: Int,
  /** In the order of [CompletionKind]. */
  private val badges: List<KindBadge>,
) {
  /** An older JavaScript bundle can know fewer kinds, and its last badge is the one of a plain name. */
  fun badge(kind: CompletionKind): KindBadge = badges.getOrElse(kind.ordinal) { badges.last() }
}

/** [color] is the letter, or a small dot when [letter] is empty. [fill] is the square behind it, clear without a letter. */
data class KindBadge(
  val letter: String,
  val color: Int,
  /** The letter on the highlighted row. */
  val selectedColor: Int,
  val fill: Int,
) {
  companion object {
    /** A [fill] that is no color is clear, so it never hides the row. */
    fun of(letter: String, color: String, selectedColor: String, fill: String): KindBadge = KindBadge(
      letter, ThemeColors.parseColor(color), ThemeColors.parseColor(selectedColor), ThemeColors.parseColorOrNull(fill) ?: 0,
    )
  }
}

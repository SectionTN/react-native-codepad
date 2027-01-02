package me.sectiontn.codepad.core

import me.sectiontn.codepad.syntax.CoreNative

/** Where the stops of an accepted suggestion stand. While [active] is false only [version] says something. */
data class SnippetState(
  val active: Boolean,
  val hasPrevious: Boolean,
  /** The next move forward ends the snippet. */
  val nextIsLast: Boolean,
  /** The current stop. */
  val range: Range,
  /** Moves whenever something to draw changes. */
  val version: Int,
)

data class SnippetStop(
  val range: Range,
  val current: Boolean,
  /** Follows the current one. */
  val copy: Boolean,
  /** The caret goes there at the end. */
  val last: Boolean,
)

/** The stops of an accepted suggestion in one editor, kept in the core. Main thread only. */
class Snippets internal constructor(private val core: EditorCore) {
  private val raw = IntArray(STATE_INTS)

  val state: SnippetState
    get() {
      CoreNative.snippetState(core.handle(), raw)
      return SnippetState(
        active = raw[0] != 0,
        hasPrevious = raw[1] != 0,
        nextIsLast = raw[2] != 0,
        range = Range(raw[3], raw[4]),
        version = raw[5],
      )
    }

  /** Every stop in the order of the text, one that holds others before them. */
  val stops: List<SnippetStop>
    get() {
      val ints = CoreNative.snippetRanges(core.handle())
      return List(ints.size / STOP_INTS) {
        val at = it * STOP_INTS
        val flags = ints[at + 2]
        SnippetStop(Range(ints[at], ints[at + 1]), flags and CURRENT != 0, flags and COPY != 0, flags and LAST != 0)
      }
    }

  /**
   * Tab moves forward, Shift+Tab back, once the list passed on the key and the keyboard's word is ended. False when the
   * key does what it does without a snippet.
   */
  fun move(forward: Boolean): Boolean = core.moveSnippet(forward)

  /** The text and the selection stay. */
  fun end() = core.endSnippet()

  private companion object {
    // The ints of cp_snippet and of a stop in cp_snippet_ranges.
    const val STATE_INTS = 6
    const val STOP_INTS = 3

    // CP_SNIPPET_*.
    const val CURRENT = 1
    const val COPY = 2
    const val LAST = 4
  }
}

package me.sectiontn.codepad.view

import me.sectiontn.codepad.core.Change
import me.sectiontn.codepad.layout.LayoutCache
import me.sectiontn.codepad.syntax.shiftSpans

/** The spans the edited lines had, moved along with each edit and painted until a parse lands. */
internal class KeptSpans {
  private val lines = LayoutCache<IntArray>(MOST)

  val size: Int get() = lines.size

  operator fun get(line: Int): IntArray? = lines[line]

  /** Only lines with colors, so an editor that shows none keeps nothing. */
  fun keep(line: Int, spans: IntArray?) {
    if (spans == null || spans.isEmpty()) lines.remove(line) else lines.put(line, spans)
  }

  fun clear() = lines.clear()

  /** [change] began at [column] of [line]. [laidOut] gives the spans of a line that still has its layout. */
  fun edited(line: Int, column: Int, change: Change, laidOut: (line: Int) -> IntArray?) {
    val (_, removed, inserted) = change
    val gone = removed.count { it == '\n' }
    val added = inserted.count { it == '\n' }
    val head = laidOut(line) ?: lines[line]
    if (gone == 0 && added == 0) {
      keep(line, head?.let { shiftSpans(it, column, removed.length, inserted.length) })
      return
    }
    // What stands in front of the change and behind it, where the lines it is on begin and end now.
    val tail = if (gone == 0) head else laidOut(line + gone) ?: lines[line + gone]
    val from = if (gone == 0) column + removed.length else afterBreak(removed)
    val to = if (added == 0) column + inserted.length else afterBreak(inserted)
    val before = head?.let { shiftSpans(it, column, REST_OF_LINE, 0) } ?: NONE
    val behind = tail?.let { shiftSpans(it, 0, from, to) } ?: NONE
    lines.shift(line, gone + 1, added + 1)
    if (added == 0) {
      keep(line, before + behind)
    } else {
      keep(line, before)
      keep(line + added, behind)
    }
  }

  private fun afterBreak(text: String): Int = text.length - text.lastIndexOf('\n') - 1

  companion object {
    /** The most lines with edits before one frame that keep their colors. */
    const val MOST = 256

    // More units than a line can have.
    private const val REST_OF_LINE = 1 shl 30
    private val NONE = IntArray(0)
  }
}

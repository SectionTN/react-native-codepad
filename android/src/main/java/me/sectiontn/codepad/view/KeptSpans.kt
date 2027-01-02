package me.sectiontn.codepad.view

import me.sectiontn.codepad.core.Change
import me.sectiontn.codepad.layout.LayoutCache
import me.sectiontn.codepad.syntax.shiftSpans

/** The spans the edited lines had, moved along with each edit and painted until a parse lands. */
internal class KeptSpans {
  // work is how many numbers the edits of the line went through since it was laid out.
  private class Kept(val spans: IntArray, val work: Int)

  private val lines = LayoutCache<Kept>(MOST)

  val size: Int get() = lines.size

  operator fun get(line: Int): IntArray? = lines[line]?.spans

  fun keep(line: Int, spans: IntArray) = put(line, Kept(spans, 0))

  fun clear() = lines.clear()

  /** [change] began at [column] of [line]. [laidOut] gives the spans of a line that still has its layout. */
  fun edited(line: Int, column: Int, change: Change, laidOut: (line: Int) -> IntArray?) {
    val (_, removed, inserted) = change
    val gone = removed.count { it == '\n' }
    val added = inserted.count { it == '\n' }
    fun shown(at: Int): Kept? = laidOut(at)?.let { Kept(it, 0) } ?: lines[at]
    val head = shown(line)
    if (gone == 0 && added == 0) {
      put(line, head?.shifted(column, removed.length, inserted.length))
      return
    }
    // What stands in front of the change and behind it, where the lines it is on begin and end now.
    val tail = if (gone == 0) head else shown(line + gone)
    val from = if (gone == 0) column + removed.length else afterBreak(removed)
    val to = if (added == 0) column + inserted.length else afterBreak(inserted)
    val before = head?.shifted(column, REST_OF_LINE, 0)
    val behind = tail?.shifted(0, from, to)
    lines.shift(line, gone + 1, added + 1)
    if (added == 0) {
      put(line, if (before == null || behind == null) before ?: behind else Kept(before.spans + behind.spans, before.work + behind.work))
    } else {
      put(line, before)
      put(line + added, behind)
    }
  }

  // Only lines with colors, so an editor that shows none keeps nothing.
  private fun put(line: Int, kept: Kept?) {
    if (kept == null || kept.spans.isEmpty()) lines.remove(line) else lines.put(line, kept)
  }

  // Null once many edits on a long line would take longer than a frame without its colors is worth.
  private fun Kept.shifted(start: Int, removed: Int, inserted: Int): Kept? =
    if (work + spans.size > MOST_WORK) null else Kept(shiftSpans(spans, start, removed, inserted), work + spans.size)

  private fun afterBreak(text: String): Int = text.length - text.lastIndexOf('\n') - 1

  companion object {
    /** The most lines with edits before one frame that keep their colors. */
    const val MOST = 256

    // 16 edits on a line with 20,000 spans, and 1,000 on one with 300.
    private const val MOST_WORK = 1_000_000

    // More units than a line can have.
    private const val REST_OF_LINE = 1 shl 30
  }
}

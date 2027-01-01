package me.sectiontn.codepad.input

import me.sectiontn.codepad.core.Change
import me.sectiontn.codepad.core.SidedChange

/** What the editor changed without the keyboard knowing, in the text as the keyboard has it, to find the places it names. */
internal class UnheardChanges {
  // Made one after the other, the first in the text the keyboard knows, they give the editor's text.
  private class Hidden(var start: Int, var removed: Int, var inserted: Int, val beforeCaret: Boolean) {
    val end: Int get() = start + removed
    val newEnd: Int get() = start + inserted
    val delta: Int get() = inserted - removed
  }

  private val all = ArrayList<Hidden>()

  val isEmpty: Boolean get() = all.isEmpty()

  fun clear() = all.clear()

  fun add(made: SidedChange) {
    all.add(Hidden(made.change.start, made.change.removed.length, made.change.inserted.length, made.beforeCaret))
  }

  /** Where a place of the keyboard's text is in the editor's. */
  fun offset(heard: Int): Int = all.fold(heard) { at, hidden ->
    when {
      at >= hidden.end && (at > hidden.start || hidden.beforeCaret) -> at + hidden.delta
      at > hidden.start -> minOf(at, hidden.newEnd)
      else -> at
    }
  }

  /** The keyboard's own [change] of the editor's text, which its text gets too, so what is behind it moves in both. */
  fun typed(change: Change) {
    var start = change.start
    var end = change.end
    val added = change.inserted.length
    for (hidden in all.asReversed()) {
      if (start >= hidden.newEnd && (end > hidden.start || hidden.beforeCaret)) {
        start -= hidden.delta
        end -= hidden.delta
      } else if (end <= hidden.start) {
        hidden.start += added - (end - start)
      } else {
        // It took a part of that change along, and what is left of both counts as one.
        val from = minOf(start, hidden.start)
        val knownEnd = if (end >= hidden.newEnd) end - hidden.delta else hidden.end
        hidden.inserted = maxOf(end, hidden.newEnd) - from - (end - start) + added
        hidden.removed = added
        hidden.start = from
        start = from
        end = knownEnd
      }
    }
  }
}

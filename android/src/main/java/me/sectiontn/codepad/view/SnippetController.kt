package me.sectiontn.codepad.view

import me.sectiontn.codepad.core.CompletionDisplay
import me.sectiontn.codepad.core.Range
import me.sectiontn.codepad.core.SnippetState
import me.sectiontn.codepad.core.SnippetStop

/** Where the user is in an accepted suggestion with placeholders. [last]: the next move ends it. */
data class SnippetEvent(val range: Range, val hasPrevious: Boolean, val last: Boolean)

/** What the chip on the keyboard says. */
internal enum class SnippetChip { Next, Done }

/** The chip for a snippet, null for none. An open strip with a list stands in its place. */
internal fun snippetChip(snippet: SnippetState, display: CompletionDisplay, docked: Boolean, stripOpen: Boolean): SnippetChip? {
  if (!snippet.active || display == CompletionDisplay.App || !docked || stripOpen) return null
  return if (snippet.nextIsLast) SnippetChip.Done else SnippetChip.Next
}

/** What the view knows of the stops of an accepted suggestion, and the app's event for them. Main thread only. */
internal class SnippetController(private val source: Source, private val listener: () -> ((SnippetEvent?) -> Unit)?) {
  interface Source {
    val state: SnippetState
    val stops: List<SnippetStop>
  }

  private var state = NONE
  private var stale = false
  private var sent: SnippetEvent? = null
  private var drawn: List<SnippetStop> = emptyList()
  private var drawnVersion = 0

  /** The core is asked once after any number of changes, and never before a suggestion went in. */
  val current: SnippetState
    get() {
      if (stale) read()
      return state
    }

  val active: Boolean get() = current.active

  /** Read once for each change. */
  val stops: List<SnippetStop>
    get() {
      val now = current
      if (!now.active) return emptyList()
      if (drawn.isEmpty() || drawnVersion != now.version) {
        drawn = source.stops
        drawnVersion = now.version
      }
      return drawn
    }

  /** The text or the caret changed. */
  fun touch() {
    if (state.active) stale = true
  }

  /** An item went in, and only that starts a snippet. */
  fun accepted() = read()

  /** Once per frame, after the draw. */
  fun report() {
    val now = current
    if (!now.active && sent == null) return
    val tell = listener() ?: return
    val event = if (now.active) SnippetEvent(now.range, now.hasPrevious, now.nextIsLast) else null
    if (event == sent) return
    sent = event
    tell(event)
  }

  /** Another document. The app hears that the snippet is gone with the next report. */
  fun reset() {
    state = NONE
    stale = false
    drawn = emptyList()
  }

  private fun read() {
    stale = false
    state = source.state
    if (!state.active) drawn = emptyList()
  }

  private companion object {
    val NONE = SnippetState(active = false, hasPrevious = false, nextIsLast = false, range = Range(0, 0), version = 0)
  }
}

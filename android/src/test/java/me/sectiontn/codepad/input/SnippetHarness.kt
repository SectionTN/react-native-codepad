package me.sectiontn.codepad.input

import me.sectiontn.codepad.core.Change
import me.sectiontn.codepad.core.ChangeOrigin
import me.sectiontn.codepad.core.CompletionConfig
import me.sectiontn.codepad.core.CompletionKind
import me.sectiontn.codepad.core.EditorCore
import me.sectiontn.codepad.core.Selection

/** Puts a suggestion with placeholders in at the caret, which selects its first stop. */
internal fun EditorCore.acceptSnippet(text: String) {
  completions.configure(CompletionConfig(enabled = true, builtIn = false, provider = true))
  val id = completions.show(0L, 0).request
  checkNotNull(completions.request(id))
  check(completions.answer(id, intArrayOf(1, text.length, -1, -1, -1, CompletionKind.Snippet.ordinal, 1, -1, -1, 0), "x$text", false))
  completions.sync(0L, 0)
  check(completions.accept()) { "the suggestion did not go in" }
}

/** Selects the [n]th place of [text]. */
internal fun EditorCore.selectText(text: String, n: Int = 1) {
  var at = -1
  repeat(n) { at = document.text().indexOf(text, at + 1) }
  check(at >= 0) { "no $text" }
  setSelection(at, at + text.length)
}

/** An editor and its keyboard session, wired as the view does it. */
internal class SnippetHarness(snippet: String, before: String = "", after: String = "") {
  val core = EditorCore(before + after)
  val ime = ImeSession(core)

  /** What the app hears. */
  val changes = ArrayList<Pair<Change, ChangeOrigin>>()

  /** How often the view has to start the keyboard again. */
  var restarts = 0
  val text: String get() = core.document.text()
  val caret: Int get() = core.selection.also { check(it.isEmpty) { "$it is selected" } }.head

  init {
    core.setSelection(before.length, before.length)
    core.onChange = { change, origin ->
      if (!ime.applying && ime.onExternalChange(change)) restarts++
      changes.add(change to origin)
    }
    core.acceptSnippet(snippet)
    changes.clear()
  }

  /** The text the app has when it makes each change it heard of in [from]. */
  fun rebuilt(from: String): String = changes.fold(from) { text, (c, _) ->
    check(text.substring(c.start, c.end) == c.removed) { "$c does not fit $text" }
    text.replaceRange(c.start, c.end, c.inserted)
  }

  fun selectAt(offset: Int) {
    core.setSelection(offset, offset)
    check(core.selection == Selection(offset, offset))
  }
}

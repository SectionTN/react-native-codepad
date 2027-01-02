package me.sectiontn.codepad.input

import me.sectiontn.codepad.core.Change
import me.sectiontn.codepad.core.ChangeOrigin
import me.sectiontn.codepad.core.EditorCore
import me.sectiontn.codepad.core.Range
import me.sectiontn.codepad.core.SidedChange
import kotlin.math.abs

/**
 * The IME protocol over the core: composing range, batch depth and the text windows a keyboard reads.
 * Pure Kotlin, so recorded keyboard sessions replay on the JVM.
 */
class ImeSession(private val core: EditorCore, private val inSnippet: () -> Boolean = { core.snippets.state.active }) {
  var composing: Range? = null
    private set

  var batchDepth = 0
    private set

  /** True while a session call mutates the core, so the view can tell IME edits from external ones. */
  var applying = false
    private set

  /** The text it composes is not the editor's any more, which the view answers with restartInput. */
  var lost = false
    private set

  private var groupOpen = false
  private val doc get() = core.document

  // Since the keyboard last knew where it is in the editor's text.
  private val unheard = UnheardChanges()

  // While a group ends, whose copies come through onExternalChange too when no session call runs.
  private var ending = false

  // A key of the keyboard app that runs through the view.
  private var key: Typing? = null

  /** Tells what was typed from the copies that came with it. [selected] says that a letter was typed over a selection. */
  private class Typing(private val linked: Boolean, private val selected: Boolean) {
    private var seen = 0
    private var own = 1

    /** Whether [change], the next one, is the keyboard's own. A pair around a selection makes two, and without a snippet each one is. */
    fun owns(change: Change): Boolean {
      if (seen == 0 && selected && change.removed.isEmpty()) own = 2
      return seen++ < own || !linked
    }
  }

  private fun typing(letter: Boolean) = Typing(inSnippet(), letter && !core.selection.isEmpty)

  fun commitText(text: String, newCursorPosition: Int): Boolean = mutate {
    val region = composing
    if (region != null) {
      composing = null
      placeCaret(region.start, text.length, newCursorPosition, replaceRegion(region, text))
      endComposition()
    } else {
      val start = core.selection.min
      val letter = text.isNotEmpty() && text.codePointCount(0, text.length) == 1
      val along = edit(letter) {
        when {
          letter -> core.typeText(text)
          text.isNotEmpty() || !core.selection.isEmpty -> core.insertText(text, ChangeOrigin.Input)
        }
      }
      if (newCursorPosition != 1) placeCaret(start, text.length, newCursorPosition, along)
    }
  }

  fun setComposingText(text: String, newCursorPosition: Int): Boolean = mutate {
    val region = composing ?: core.selection.range
    beginComposition()
    val along = replaceRegion(region, text)
    composing = Range(region.start, region.start + text.length)
    follow(along)
    placeCaret(region.start, text.length, newCursorPosition, along)
  }

  fun setComposingRegion(start: Int, end: Int): Boolean = mutate {
    val a = offset(start)
    val b = offset(end)
    composing = if (a == b) null else Range(minOf(a, b), maxOf(a, b))
    if (composing == null) closeGroup()
  }

  fun finishComposingText(): Boolean = mutate { endComposition() }

  /** The suggestion pick of newer keyboards: end composing, swap an absolute range, place the caret like a commit. */
  fun replaceText(start: Int, end: Int, text: String, newCursorPosition: Int): Boolean = mutate {
    endComposition()
    val a = offset(start)
    val b = offset(end)
    val region = Range(minOf(a, b), maxOf(a, b))
    placeCaret(region.start, text.length, newCursorPosition, replaceRegion(region, text))
  }

  data class Window(val text: String, val selStart: Int, val selEnd: Int, val offset: Int)

  /** Deletes around the selection, widened past the composing text, with the exact lengths the IME sent. */
  fun deleteSurroundingText(before: Int, after: Int): Boolean = mutate {
    val sel = core.selection
    val a = minOf(sel.min, composing?.start ?: sel.min)
    val b = maxOf(sel.max, composing?.end ?: sel.max)
    val single = before == 1 && after == 0 && sel.isEmpty && composing == null
    if (single && core.settings.autoCloseBrackets && core.deletesPair(a)) {
      edit { core.inputReplace(a - 1, a + 1, "") }
      return@mutate
    }
    deleteAround(maxOf(0, a - maxOf(0, before)), a, b, minOf(doc.length, b + maxOf(0, after)), single)
  }

  fun deleteSurroundingTextInCodePoints(before: Int, after: Int): Boolean = mutate {
    val sel = core.selection
    val a = minOf(sel.min, composing?.start ?: sel.min)
    val b = maxOf(sel.max, composing?.end ?: sel.max)
    var end = b
    var n = after
    while (n > 0 && end < doc.length) {
      end++
      if (end < doc.length && pairEndsAt(end)) end++
      n--
    }
    var start = a
    n = before
    while (n > 0 && start > 0) {
      start--
      if (start > 0 && pairEndsAt(start)) start--
      n--
    }
    deleteAround(start, a, b, end, typing = false)
  }

  fun textBeforeCursor(n: Int): String {
    val end = core.selection.min
    return doc.text(maxOf(0, end - n.coerceIn(0, MAX_WINDOW)), end)
  }

  fun textAfterCursor(n: Int): String {
    val start = core.selection.max
    return doc.text(start, minOf(doc.length, start + n.coerceIn(0, MAX_WINDOW)))
  }

  fun selectedText(): String? {
    val sel = core.selection
    return if (sel.isEmpty) null else doc.text(sel.min, sel.max)
  }

  /** The text around the selection with selection offsets relative to it, as SurroundingText wants them. */
  fun window(before: Int, after: Int): Window {
    val sel = core.selection
    val start = maxOf(0, sel.min - before.coerceIn(0, MAX_WINDOW))
    val end = minOf(doc.length, sel.max + after.coerceIn(0, MAX_WINDOW))
    return Window(doc.text(start, end), sel.min - start, sel.max - start, start)
  }

  /** The same for the keyboard, which learns where it is from that. */
  fun surroundings(before: Int, after: Int): Window = window(before, after).also { told() }

  fun setSelection(start: Int, end: Int): Boolean = mutate { select(offset(start), offset(end)) }

  fun beginBatchEdit(): Boolean {
    batchDepth++
    return true
  }

  /** Returns true while an outer batch is still open. */
  fun endBatchEdit(): Boolean {
    if (batchDepth > 0) batchDepth--
    return batchDepth > 0
  }

  /** A change the session did not make. Returns true when it hit the composing text, which the view answers with restartInput. */
  fun onExternalChange(change: Change): Boolean {
    val key = key
    when {
      // endGroup notes these itself.
      ending -> {}
      key?.owns(change) == true -> unheard.typed(change)
      key != null || !unheard.isEmpty -> core.made?.let(unheard::add)
    }
    if (composing == null) return false
    val hit = moveComposing(change, beforeCaret = true)
    closeGroup()
    return hit
  }

  /** Runs a key that the keyboard app sends, or something like it. */
  fun <T> key(block: () -> T): T {
    key = typing(letter = true)
    try {
      return block()
    } finally {
      key = null
    }
  }

  /** Ends the undo step of a word that goes on. Returns the copies that waited for it, which move every offset from before. */
  fun endStep(): List<Change> = closeGroup()

  /** The keyboard knows the editor's selection now, so the next places it names count from there. */
  fun told() = unheard.clear()

  fun reset() {
    composing = null
    closeGroup()
    batchDepth = 0
    unheard.clear()
    lost = false
  }

  /** Deletes [b, end) then [start, a) as one undo step and shifts the composing range past the gap before it. */
  private fun deleteAround(start: Int, a: Int, b: Int, end: Int, typing: Boolean) {
    val both = start < a && end > b
    if (both) core.undo.beginGroup()
    if (end > b) follow(edit { core.inputReplace(b, end, "") })
    if (start < a) {
      val along = edit { core.inputReplace(start, a, "", typing) }
      composing = composing?.let { Range(it.start - (a - start), it.end - (a - start)) }
      follow(along)
    }
    if (both) endGroup()
  }

  // A place the keyboard names, which counts from the text it knows.
  private fun offset(heard: Int): Int = unheard.offset(heard).coerceIn(0, doc.length)

  // One edit of the keyboard. Returns what came with it.
  private inline fun edit(letter: Boolean = false, block: () -> Unit): List<SidedChange> {
    val typing = typing(letter)
    val (own, along) = core.changesOf(block).partition { typing.owns(it.change) }
    for (made in own) unheard.typed(made.change)
    return hide(along)
  }

  private fun select(anchor: Int, head: Int) {
    // A caret that leaves its stop writes the copies that still wait.
    follow(hide(core.changesOf { core.setSelection(anchor, head) }))
  }

  private fun endGroup(): List<Change> {
    ending = true
    val copies = try {
      core.changesOf { core.undo.endGroup() }
    } finally {
      ending = false
    }
    hide(copies)
    // The view hands on a change the session did not ask for.
    if (applying) follow(copies)
    return copies.map { it.change }
  }

  // The keyboard hears nothing of these.
  private fun hide(changes: List<SidedChange>): List<SidedChange> = changes.onEach(unheard::add)

  private fun follow(changes: List<SidedChange>) {
    for (made in changes) {
      // A copy right behind the composed text is a part of the same word, which the keyboard does not know.
      val joins = !made.beforeCaret && made.change.start == composing?.end
      if (joins) composing = null
      if (joins || moveComposing(made.change, made.beforeCaret)) lost = true
    }
  }

  // Moves the composing text along with a change beside it. True when the change hit it, and it is none any more.
  private fun moveComposing(change: Change, beforeCaret: Boolean): Boolean {
    val c = composing ?: return false
    val inside = change.start > c.start && change.start < c.end
    val overlaps = change.start < c.end && change.end > c.start
    if (inside || overlaps) {
      composing = null
      return true
    }
    if (change.end <= c.start && (change.start < c.start || beforeCaret)) composing = Range(c.start + change.delta, c.end + change.delta)
    return false
  }

  private fun pairEndsAt(index: Int): Boolean =
    Character.isLowSurrogate(doc.charAt(index)) && Character.isHighSurrogate(doc.charAt(index - 1))

  private companion object {
    const val MAX_WINDOW = 8192
  }

  /** Replaces [region] through the smallest edit, so a composition that grows is a one char insert. Returns what came with it. */
  private fun replaceRegion(region: Range, text: String): List<SidedChange> {
    val old = doc.text(region.start, region.end)
    val shortest = minOf(old.length, text.length)
    var prefix = 0
    while (prefix < shortest && old[prefix] == text[prefix]) prefix++
    if (prefix in 1 until text.length && Character.isHighSurrogate(text[prefix - 1])) prefix--
    var suffix = 0
    while (suffix < shortest - prefix && old[old.length - 1 - suffix] == text[text.length - 1 - suffix]) suffix++
    if (suffix in 1 until text.length - prefix && Character.isLowSurrogate(text[text.length - suffix])) suffix--
    if (prefix == old.length && prefix == text.length) return emptyList()
    if (prefix + suffix == shortest && inSnippet()) {
      prefix = atCaret(old, text, prefix, core.selection.head - region.start)
      suffix = shortest - prefix
    }
    return edit { core.inputReplace(region.start + prefix, region.end - suffix, text.substring(prefix, text.length - suffix)) }
  }

  // Beside a letter like it, a typed or deleted one fits in two places. The one that ends at the caret counts.
  private fun atCaret(old: String, text: String, prefix: Int, caret: Int): Int {
    val longer = if (text.length > old.length) text else old
    val length = abs(text.length - old.length)
    val start = if (longer === text) caret else caret - length
    if (start !in 0 until prefix) return prefix
    for (i in start until prefix) if (longer[i] != longer[i + length]) return prefix
    return start
  }

  /** The InputConnection caret rule: positive counts from the end of the new text, zero or less from its start. */
  private fun placeCaret(start: Int, length: Int, newCursorPosition: Int, along: List<SidedChange>) {
    val caret = if (newCursorPosition > 0) start + length + newCursorPosition - 1 else start + newCursorPosition
    val moved = UnheardChanges().also { along.forEach(it::add) }.offset(caret)
    select(moved, moved)
  }

  private fun beginComposition() {
    if (groupOpen) return
    groupOpen = true
    core.undo.beginGroup()
  }

  private fun endComposition() {
    composing = null
    closeGroup()
  }

  private fun closeGroup(): List<Change> {
    if (!groupOpen) return emptyList()
    groupOpen = false
    return endGroup()
  }

  private inline fun mutate(block: () -> Unit): Boolean {
    applying = true
    try {
      core.asOneEdit(block)
    } finally {
      applying = false
    }
    return true
  }
}

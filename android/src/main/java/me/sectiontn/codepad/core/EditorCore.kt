package me.sectiontn.codepad.core

import java.util.concurrent.locks.ReentrantReadWriteLock
import kotlin.concurrent.read
import kotlin.concurrent.write
import me.sectiontn.codepad.syntax.CoreNative

/**
 * The editing state behind one editor, kept in the core: document, selection, history, decorations and search. Only
 * the main thread mutates it. Other threads read under [read]. [close] frees the core, on unmount or when a new core
 * replaces this one, since minSdk 24 has no Cleaner.
 */
class EditorCore(initialText: String = "", clock: (() -> Long)? = null) : AutoCloseable {
  private val host = EditorHost(clock)
  private val ref = LongArray(1)
  // Read held by every read {} and taken for write by close, so a reader never sees the handle freed under it.
  private val life = ReentrantReadWriteLock()
  @Volatile private var native: Long = CoreNative.editorNew(host, initialText, clock != null, ref)

  val document = Document(this)
  val undo = UndoManager(this)
  val decorations = DecorationSet(this)
  val completions = Completions(this)
  val snippets = Snippets(this)

  var settings = EditorSettings()
    set(value) {
      field = value
      CoreNative.editorSettings(handle(), value.tabSize, value.insertSpaces, value.autoIndent, value.autoCloseBrackets)
    }

  var onChange: ((Change, ChangeOrigin) -> Unit)? = null
  var onSelectionChange: ((Selection) -> Unit)? = null

  /** Once after each call, or each [asOneEdit], that changed the text. All of its changes are in by then. */
  var onTextChange: (() -> Unit)? = null

  // The text changed since the call, or the calls that count as one, began.
  internal var textChanged = false
    private set
  private var joined = 0

  // The first change the edit in progress reported, so it can return it. A nested edit from a listener gets its own.
  private var changeSlot: Array<Change?>? = null

  // Where the block of changesOf that runs now has its changes noted.
  private var noted: ArrayList<SidedChange>? = null

  // The caret after the last change or move, and the revision of that change.
  private var caret = 0
  private var told = 0

  /** The change that [onChange] tells of now. */
  internal var made: SidedChange? = null
    private set

  init {
    host.onChange = { change, origin ->
      changeSlot?.let { if (it[0] == null) it[0] = change }
      made = sided(change).also { noted?.add(it) }
      textChanged = true
      onChange?.invoke(change, origin)
      // It holds the removed text, which can be a whole file.
      made = null
    }
    host.onSelection = {
      // The core tells of a caret that an edit moves before it tells of the edit, which still needs the old one.
      if (document.revision == told) caret = it.head
      onSelectionChange?.invoke(it)
    }
    settings = settings
  }

  /** Any thread. The life lock keeps the editor from being freed during the read. */
  val selection: Selection
    get() = life.read {
      val packed = CoreNative.editorSelection(handle())
      Selection((packed shr 32).toInt(), packed.toInt())
    }

  val canUndo: Boolean get() = life.read { CoreNative.editorHistory(handle()) and 1 != 0 }
  val canRedo: Boolean get() = life.read { CoreNative.editorHistory(handle()) and 2 != 0 }

  /** False once [close] freed the core. Main thread. */
  internal val isOpen: Boolean get() = native != 0L

  internal fun handle(): Long {
    val h = native
    check(h != 0L) { "the editor core is closed" }
    return h
  }

  /** Synchronous reads from another thread. Writers hold the lock only while the core swaps the text. */
  fun <T> read(block: () -> T): T = life.read {
    val h = handle()
    CoreNative.lockShared(h)
    try {
      block()
    } finally {
      CoreNative.unlockShared(h)
    }
  }

  override fun close() = life.write {
    val h = native
    if (h == 0L) return@write
    native = 0L
    CoreNative.editorFree(h, ref[0])
  }

  // A core call that may run the callbacks: what they threw surfaces here, after the core returned.
  // Each call gets its own change slot, so an edit nested in any listener never fills the outer call's slot.
  private inline fun <T> mutate(slot: Array<Change?> = arrayOfNulls(1), block: (Long) -> T): T {
    val outer = changeSlot
    changeSlot = slot
    val result = try {
      block(handle()).also { host.rethrow() }
    } finally {
      changeSlot = outer
    }
    tellText()
    return result
  }

  // Not in the middle of a call, where a listener can make another one before all the copies are in.
  private fun tellText() {
    if (!textChanged || joined > 0 || changeSlot != null) return
    textChanged = false
    onTextChange?.invoke()
  }

  internal fun join(by: Int) {
    joined += by
    tellText()
  }

  /** What [block] calls counts as one edit for [onTextChange]. */
  internal inline fun <T> asOneEdit(block: () -> T): T {
    join(1)
    try {
      return block()
    } finally {
      join(-1)
    }
  }

  /** Runs [block] and returns every change made meanwhile, for the offsets that were worked out before it. */
  internal inline fun changesOf(block: () -> Unit): List<SidedChange> {
    val own = ArrayList<SidedChange>()
    val outer = noteIn(own)
    try {
      block()
    } finally {
      noteIn(outer)
      outer?.addAll(own)
    }
    return own
  }

  internal fun noteIn(list: ArrayList<SidedChange>?): ArrayList<SidedChange>? {
    if (list != null) {
      caret = selection.head
      told = document.revision
    }
    return noted.also { noted = list }
  }

  private fun sided(change: Change): SidedChange {
    val before = caret
    caret = selection.head
    told = change.revision
    // One that only puts text in right at the caret was made in front of it when it moved it.
    return SidedChange(change, change.end <= before && (change.start < before || caret != before))
  }

  fun replace(start: Int, end: Int, text: String, origin: ChangeOrigin = ChangeOrigin.Api): Change =
    applyChange(start, end, text, origin, typing = false, caretAfter = false)

  /**
   * Every mutation goes through here. [typing] marks single key input that may coalesce in the history.
   * [caretAfter] puts a collapsed caret after the inserted text instead of mapping the selection.
   */
  internal fun applyChange(start: Int, end: Int, text: String, origin: ChangeOrigin, typing: Boolean, caretAfter: Boolean): Change {
    val slot = arrayOfNulls<Change>(1)
    mutate(slot) { CoreNative.editorReplace(it, start, end, text, origin.ordinal, typing, caretAfter) }
    return checkNotNull(slot[0])
  }

  fun insertText(text: String, origin: ChangeOrigin = ChangeOrigin.Api) =
    mutate { CoreNative.editorInsert(it, text, origin.ordinal) }

  /** A keyboard edit. The selection maps through the change like any edit. Single unit deletes coalesce like typed backspaces. */
  fun inputReplace(start: Int, end: Int, text: String, typing: Boolean = false): Change =
    applyChange(start, end, text, ChangeOrigin.Input, typing, caretAfter = false)

  fun setText(text: String, keepHistory: Boolean = false) = mutate { CoreNative.editorSetText(it, text, keepHistory) }

  /**
   * Replaces the decorations. [revision] is the document revision they were computed for, below zero for the current
   * one. False when the edits since then are no longer known, which keeps the current set.
   */
  fun setDecorations(items: List<Decoration>, revision: Int): Boolean = decorations.replace(items, revision)

  internal fun acceptCompletion(id: Int): Boolean = mutate { CoreNative.completionAccept(it, id) }

  internal fun endGroup() = mutate { CoreNative.editorEndGroup(it) }

  internal fun moveSnippet(forward: Boolean): Boolean = mutate { CoreNative.snippetMove(it, forward) }

  internal fun endSnippet() = mutate { CoreNative.snippetEnd(it) }

  /** One code point at a time, through auto close and auto indent. */
  fun typeText(text: String) = mutate { CoreNative.editorType(it, text) }

  fun insertNewline() = command(CMD_NEWLINE)
  fun tab() = command(CMD_TAB)
  fun shiftTab() = command(CMD_SHIFT_TAB)
  fun indent() = command(CMD_INDENT)
  fun outdent() = command(CMD_OUTDENT)
  fun backspace() = command(CMD_BACKSPACE)
  fun delete() = command(CMD_DELETE)
  fun undo(): Boolean = command(CMD_UNDO)
  fun redo(): Boolean = command(CMD_REDO)
  fun selectAll() = command(CMD_SELECT_ALL)

  fun setSelection(anchor: Int, head: Int) = mutate { CoreNative.editorSetSelection(it, anchor, head) }

  fun move(unit: TextMovement.Unit, forward: Boolean, extend: Boolean) =
    mutate { CoreNative.editorMove(it, unit.ordinal, forward, extend) }

  fun selectWordAt(offset: Int) = mutate { CoreNative.editorSelectWordAt(it, offset) }

  /** The word [selectWordAt] would select, without moving the selection. */
  fun wordRangeAt(offset: Int): Range {
    val packed = CoreNative.docWordAt(handle(), offset)
    return Range((packed ushr 32).toInt(), packed.toInt())
  }

  /** True when a backspace at [caret] removes an auto closed pair. */
  fun deletesPair(caret: Int): Boolean = CoreNative.editorDeletesPair(handle(), caret)

  /** The bracket at the caret and its partner. A snapshot at the document revision skips strings and comments. */
  fun bracketMatch(snapshot: Long): IntArray? {
    val out = IntArray(2)
    return if (CoreNative.editorBracketMatch(handle(), snapshot, selection.head, out)) out else null
  }

  data class SearchHit(val index: Int, val total: Int)

  val searchActive: Boolean get() = CoreNative.editorSearchActive(handle())

  /** The matches as start and end pairs, computed on the calling thread when stale. */
  val matches: IntArray get() = CoreNative.editorMatches(handle())
  val matchCount: Int get() = CoreNative.editorMatchCount(handle())

  /** True when a match attempt hit PCRE2's match limit, so the matches stop there. */
  val matchLimited: Boolean get() = CoreNative.editorMatchLimited(handle())

  /** True while a query is active and its matches belong to an older revision. */
  val searchStale: Boolean get() = CoreNative.editorSearchStale(handle())

  /** An invalid regex throws IllegalArgumentException with PCRE2's message and clears the search. */
  fun setSearch(query: SearchQuery) {
    var flags = 0
    if (query.regex) flags = flags or SEARCH_REGEX
    if (query.caseSensitive) flags = flags or SEARCH_CASE
    if (query.wholeWord) flags = flags or SEARCH_WORD
    val error = arrayOfNulls<String>(1)
    if (!CoreNative.editorSetSearch(handle(), query.text, flags, error)) {
      throw IllegalArgumentException(error[0] ?: "invalid regex")
    }
  }

  fun clearSearch() = CoreNative.editorClearSearch(handle())

  /** Computes the matches on the calling thread when they are stale. */
  fun ensureMatches() {
    CoreNative.editorMatches(handle())
  }

  /** The compiled query for a worker, 0 without a search. The caller releases it with [Searcher.release]. */
  fun compiledSearch(): Long = CoreNative.editorSearchQuery(handle())

  /** The current text for a worker, unchanged by later edits. The caller releases it with [Searcher.releaseText]. */
  fun textSnapshot(): Long = CoreNative.editorText(handle())

  /** Stores matches computed elsewhere. False when the document moved on since [revision]. */
  fun acceptMatches(revision: Int, matches: IntArray, limited: Boolean): Boolean =
    CoreNative.editorAcceptMatches(handle(), revision, matches, limited)

  fun findNext(): SearchHit? = find(true)

  fun findPrevious(): SearchHit? = find(false)

  fun replaceCurrent(text: String): Boolean = mutate { CoreNative.editorReplaceCurrent(it, text) }

  fun replaceAll(text: String): Int = mutate { CoreNative.editorReplaceAll(it, text) }

  /** Attaches the syntax engine, 0 to detach. A closed core has nothing to detach. */
  internal fun attach(engine: Long) {
    val h = native
    if (h != 0L) CoreNative.editorAttach(h, engine)
  }

  private fun find(forward: Boolean): SearchHit? {
    val out = IntArray(2)
    val found = mutate { CoreNative.editorFind(it, forward, out) }
    return if (found) SearchHit(out[0], out[1]) else null
  }

  private fun command(command: Int): Boolean = mutate { CoreNative.editorCommand(it, command) }

  private companion object {
    // CP_CMD_*.
    const val CMD_NEWLINE = 0
    const val CMD_TAB = 1
    const val CMD_SHIFT_TAB = 2
    const val CMD_INDENT = 3
    const val CMD_OUTDENT = 4
    const val CMD_BACKSPACE = 5
    const val CMD_DELETE = 6
    const val CMD_UNDO = 7
    const val CMD_REDO = 8
    const val CMD_SELECT_ALL = 9

    // CP_SEARCH_*.
    const val SEARCH_REGEX = 1
    const val SEARCH_CASE = 2
    const val SEARCH_WORD = 4
  }
}

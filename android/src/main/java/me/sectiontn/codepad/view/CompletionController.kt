package me.sectiontn.codepad.view

import me.sectiontn.codepad.core.CompletionConfig
import me.sectiontn.codepad.core.CompletionDisplay
import me.sectiontn.codepad.core.CompletionFlags
import me.sectiontn.codepad.core.CompletionKey
import me.sectiontn.codepad.core.CompletionKeyResult
import me.sectiontn.codepad.core.CompletionRequest
import me.sectiontn.codepad.core.CompletionRow
import me.sectiontn.codepad.core.CompletionState
import me.sectiontn.codepad.core.EditorCore
import kotlin.math.abs

/** Where the word of a list starts, in the coordinates and the dp of the caret's rect. */
data class CompletionPlace(val x: Float, val y: Float, val width: Float, val height: Float) {
  fun isNear(other: CompletionPlace): Boolean =
    abs(x - other.x) < STILL && abs(y - other.y) < STILL && abs(width - other.width) < STILL && abs(height - other.height) < STILL

  companion object {
    val NOWHERE = CompletionPlace(0f, 0f, 0f, 0f)

    // What is left of a sum of fractions is no move.
    private const val STILL = 0.1f
  }
}

/** The list as an app hears about it: its first [rows] and how many there are in [total]. A closed one has no rows. */
data class CompletionList(
  val open: Boolean,
  val rows: List<CompletionRow>,
  val total: Int,
  val selected: Int,
  val start: Int,
  val end: Int,
  val place: CompletionPlace,
  val loading: Boolean,
)

/** Keeps the core's suggestion list in step with the input and tells the app about it. Main thread only. */
class CompletionController(private val core: EditorCore, private val host: Host) {
  interface Host {
    /** The latest snapshot's pointer, 0 without one. */
    val snapshot: Long

    /** The keyboard is inside a batch. Its calls are messages of their own, so anything can run between two of them. */
    val batching: Boolean

    /** The app's listener for the list, null without one. */
    val listener: ((CompletionList) -> Unit)?

    /** True while the keyboard composes text that is no word of the code. */
    fun suspended(): Boolean

    fun post(delayMillis: Long, task: Runnable)

    fun cancel(task: Runnable)

    /** [textBefore] is the caret's line up to the caret. */
    fun request(request: CompletionRequest, textBefore: String)

    /** Nobody waits for the last request any more. */
    fun dropRequest()

    /** Whether a list the editor draws would open as a strip now. */
    fun strip(): Boolean

    /** Where an offset is in the frame just drawn, null when its line is not laid out. */
    fun placeAt(offset: Int): CompletionPlace?

    /** The list changed, so the next frame has something to report. */
    fun changed()
  }

  /** The word as it was when a list opened, another object for each list. */
  class Opening(val start: Int, val end: Int)

  /** Whether the last text or key came from a keyboard on the screen, a guess until the first one. */
  var onScreen = true

  val open: Boolean get() = state.open

  /** The list as the core has it since the last sync. */
  val current: CompletionState get() = state

  /** False in the middle of a batch, when [current] belongs to the text before it. */
  val settled: Boolean get() = !stale

  var opening = Opening(0, 0)
    private set

  /** The last list was sent away, by Escape, a blur or the app, and did not end with its word. */
  var dismissed = false
    private set

  /** A finger or the keyboard on the screen is what the person uses now, and not a mouse or keys. */
  val byTouch: Boolean get() = touched ?: onScreen

  var enabled = false
    private set

  // The editor draws the list, so it is read without a listener too and the highlight reaches every row.
  private var drawn = false

  // The last pointer was a finger or a pen, null once a key or text came after it.
  private var touched: Boolean? = null

  private var state = CLOSED

  // Something changed since the last sync, and whether a keyboard changed it.
  private var stale = false
  private var typed = false

  // The key that went down last, until it comes up.
  private var heldKey = NO_KEY

  // How many input calls are under way, one inside the other.
  private var depth = 0

  // The request that waits for its delay, and the one the app works on.
  private var waiting = 0
  private var asked = 0
  private val timer = Runnable { ask() }

  // What the last event said.
  private var sentVersion = CLOSED.version
  private var told = false
  private var rows: List<CompletionRow> = emptyList()
  private var place = CompletionPlace.NOWHERE

  // The first rows, and a page of the others around the last one asked for.
  private var head = Rows(-1, 0, emptyList())
  private var page = Rows(-1, 0, emptyList())

  fun configure(config: CompletionConfig) {
    if (!config.enabled && !enabled) return
    enabled = config.enabled
    val before = drawn
    drawn = config.enabled && config.display != CompletionDisplay.App
    // The core does not hear who draws the list, and an open one would keep the highlight and the keys of a strip.
    if (drawn != before) core.completions.configure(config.copy(enabled = false))
    core.completions.configure(config)
    resync()
  }

  /** The text or the caret changed. The sync follows at the end of the input, or before the next draw. */
  fun touch() {
    if (enabled) stale = true
  }

  /** Before a call of a keyboard, or typeText of the app. What the app or a finger did until now was not typed. */
  fun beginInput() {
    if (depth == 0) flush()
    depth++
  }

  /** [typed]: the call puts in what the user types, unlike a paste. */
  fun endInput(typed: Boolean) {
    depth--
    if (!enabled) return
    if (typed) this.typed = true
    resync()
  }

  /** A key of the system, before the keyboard app can take it. */
  fun keyDown(code: Int, onScreen: Boolean) {
    this.onScreen = onScreen
    heldKey = code
    touched = null
  }

  /** A finger, a pen or a mouse button went down on the editor or its list. */
  fun pointerDown(mouse: Boolean) {
    touched = !mouse
  }

  /** In fast typing a key comes up after the next one went down, and that one is still held then. */
  fun keyUp(code: Int) {
    if (code == heldKey) heldKey = NO_KEY
  }

  /** The keyboard app sends text or an edit. With a key held it does so for that key. */
  fun fromKeyboardApp() {
    if (heldKey == NO_KEY) onScreen = true
    touched = null
  }

  /** The editor lost the focus, and the keyboard its batch. */
  fun blur() {
    heldKey = NO_KEY
    hide()
  }

  fun afterSnapshot() {
    if (enabled) resync()
  }

  /** The only sync there is, once per batch, since each one uses up the letter that would open the list. */
  fun flush() {
    if (!stale || depth > 0 || host.batching) return
    val flags = if (typed) flags() or CompletionFlags.TYPED else flags()
    stale = false
    typed = false
    took(core.completions.sync(host.snapshot, flags))
  }

  /** [page] is how many rows show, by which Page Up and Page Down move. With 0 they move as the core does. */
  fun key(key: CompletionKey, page: Int = 0): CompletionKeyResult {
    flush()
    if (!open) return CompletionKeyResult.Pass
    val before = state.selected
    val result = core.completions.key(key, flags())
    if (key == CompletionKey.Escape && result == CompletionKeyResult.Handled) dismissed = true
    resync()
    if (page > 0 && open && result == CompletionKeyResult.Handled) {
      if (key == CompletionKey.PageDown) highlight(minOf(before + page, state.count - 1))
      if (key == CompletionKey.PageUp) highlight(maxOf(before - page, 0))
    }
    // An app draws the rows it was sent, so the highlight wraps at the last of those.
    if (!drawn && open && state.selected >= SENT_ROWS) highlight(if (key == CompletionKey.Down) 0 else SENT_ROWS - 1)
    return result
  }

  fun show() {
    if (!enabled) return
    flush()
    took(core.completions.show(host.snapshot, flags()))
  }

  fun hide() {
    if (!enabled) return
    // A letter still waiting for the end of its batch must not open the list again.
    typed = false
    dismissed = true
    core.completions.hide()
    resync()
  }

  /** [index] is a row of the last event, -1 for no highlight. */
  fun select(index: Int) {
    flush()
    if (!open) return
    val id = rows.getOrNull(index)?.id
    val now = if (id == null) -1 else head().indexOfFirst { it.id == id }
    if (now >= 0 || index == -1) highlight(now)
  }

  /** [index] is a row of the list as it is now. A strip has no highlight, since Tab takes its first chip. */
  fun highlight(index: Int) {
    if (state.strip) return
    core.completions.select(index)
    resync()
  }

  /** The first rows, read once for each change. A closed list keeps its last ones, for a strip that stays a moment. */
  fun head(): List<CompletionRow> {
    if (state.open && head.version != state.version) head = Rows(state.version, 0, core.completions.rows(0, SENT_ROWS))
    return head.rows
  }

  /** The row at [index]. The ones behind [head] are read a page at a time. */
  fun rowAt(index: Int): CompletionRow? {
    if (index < SENT_ROWS) return head().getOrNull(index)
    if (state.open && (page.version != state.version || index - page.first !in page.rows.indices)) {
      val first = maxOf(SENT_ROWS, index - PAGE_ROWS / 2)
      page = Rows(state.version, first, core.completions.rows(first, PAGE_ROWS))
    }
    return page.rows.getOrNull(index - page.first)
  }

  /** Inside an input call. [index] as in [select], -1 for the highlighted row or the first. [first] runs before the edit. */
  fun accept(index: Int, first: () -> Unit = {}): Boolean {
    if (!open) return false
    return acceptId(if (index == -1) -1 else rows.getOrNull(index)?.id ?: return false, first)
  }

  /** The item with this id, also when a letter took its row away since. */
  fun acceptId(id: Int, first: () -> Unit = {}): Boolean {
    if (!open) return false
    first()
    return core.completions.accept(id)
  }

  /** [items] and [text] as `cp_completion_answer` reads them. */
  fun answer(id: Int, items: IntArray, text: String, incomplete: Boolean) {
    if (!enabled) return
    if (id == asked) asked = 0
    core.completions.answer(id, items, text, incomplete)
    resync()
  }

  /** Once per frame, after the draw, so a listener finds the caret where it is on the screen. */
  fun report() {
    val same = state.version == sentVersion
    // In the middle of a batch the offsets belong to the text before it.
    if (stale || (same && !state.open)) return
    val listener = host.listener ?: return
    val found = if (state.open) host.placeAt(state.start) ?: place else CompletionPlace.NOWHERE
    // The place sent last, so a letter that comes with a fraction of a pixel does not move the list.
    val now = if (found.isNear(place)) place else found
    if (same && now == place) return
    sentVersion = state.version
    if (!state.open && !told) return
    told = state.open
    place = now
    if (!same) rows = if (state.open) head() else emptyList()
    listener(CompletionList(state.open, rows, state.count, state.selected, state.start, state.end, now, state.loading))
  }

  /** The view is gone or has another document. Nothing reaches the app any more. */
  fun close() {
    host.cancel(timer)
    waiting = 0
    enabled = false
    stale = false
    state = CLOSED
    sentVersion = CLOSED.version
  }

  private fun resync() {
    stale = true
    flush()
  }

  private fun flags(): Int =
    (if (onScreen) CompletionFlags.ON_SCREEN else 0) or
      (if (host.suspended()) CompletionFlags.SUSPENDED else 0) or
      (if (drawn && host.strip()) CompletionFlags.STRIP else 0)

  private fun took(next: CompletionState) {
    if (next.open && !state.open) {
      opening = Opening(next.start, next.end)
      dismissed = false
    }
    val moved = next.version != state.version
    state = next
    if ((drawn && moved) || (next.version != sentVersion && host.listener != null)) host.changed()
    val wanted = if (next.request == asked) 0 else next.request
    if (wanted != waiting) {
      host.cancel(timer)
      waiting = wanted
      if (wanted != 0) host.post(next.requestDelay.toLong(), timer)
    }
    // Not after the delay of a newer request, so the app stops its work at once.
    if (asked != 0 && next.request != asked) {
      asked = 0
      host.dropRequest()
    }
  }

  private fun ask() {
    if (!enabled) return
    val id = waiting
    waiting = 0
    val request = core.completions.request(id) ?: return
    asked = id
    val caret = core.selection.head
    host.request(request, core.document.text(caret - request.position.column, caret))
  }

  /** Some rows of the list from [first] on, as they were at [version]. */
  private class Rows(val version: Int, val first: Int, val rows: List<CompletionRow>)

  private companion object {
    // The most rows an app gets, so a long list costs a key no more than a short one.
    const val SENT_ROWS = 100
    const val PAGE_ROWS = 40

    // As KeyEvent.KEYCODE_UNKNOWN.
    const val NO_KEY = 0
    val CLOSED = CompletionState(
      open = false, byHand = false, loading = false, strip = false, count = 0, selected = -1, start = 0, end = 0,
      version = 0, request = 0, requestDelay = 0,
    )
  }
}

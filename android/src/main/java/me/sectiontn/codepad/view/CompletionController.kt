package me.sectiontn.codepad.view

import me.sectiontn.codepad.core.CompletionConfig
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

    /** Where an offset is in the frame just drawn, null when its line is not laid out. */
    fun placeAt(offset: Int): CompletionPlace?

    /** The list changed, so the next frame has something to report. */
    fun changed()
  }

  /** Whether the last text or key came from a keyboard on the screen, a guess until the first one. */
  var onScreen = true

  val open: Boolean get() = state.open

  var enabled = false
    private set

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

  fun configure(config: CompletionConfig) {
    if (!config.enabled && !enabled) return
    enabled = config.enabled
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
  }

  /** In fast typing a key comes up after the next one went down, and that one is still held then. */
  fun keyUp(code: Int) {
    if (code == heldKey) heldKey = NO_KEY
  }

  /** The keyboard app sends text or an edit. With a key held it does so for that key. */
  fun fromKeyboardApp() {
    if (heldKey == NO_KEY) onScreen = true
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

  fun key(key: CompletionKey): CompletionKeyResult {
    flush()
    if (!open) return CompletionKeyResult.Pass
    val result = core.completions.key(key, flags())
    resync()
    // An app draws the rows it was sent, so the highlight wraps at the last of those.
    if (open && state.selected >= SENT_ROWS) highlight(if (key == CompletionKey.Down) 0 else SENT_ROWS - 1)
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
    core.completions.hide()
    resync()
  }

  /** [index] is a row of the last event, -1 for no highlight. */
  fun select(index: Int) {
    flush()
    if (!open) return
    val id = rows.getOrNull(index)?.id
    val now = if (id == null) -1 else core.completions.rows(0, SENT_ROWS).indexOfFirst { it.id == id }
    if (now >= 0 || index == -1) highlight(now)
  }

  /** Inside an input call. [index] as in [select], -1 for the highlighted row or the first. [first] runs before the edit. */
  fun accept(index: Int, first: () -> Unit = {}): Boolean {
    if (!open) return false
    val id = if (index == -1) -1 else rows.getOrNull(index)?.id ?: return false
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
    if (!same) rows = if (state.open) core.completions.rows(0, SENT_ROWS) else emptyList()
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

  private fun highlight(index: Int) {
    core.completions.select(index)
    resync()
  }

  private fun flags(): Int =
    (if (onScreen) CompletionFlags.ON_SCREEN else 0) or (if (host.suspended()) CompletionFlags.SUSPENDED else 0)

  private fun took(next: CompletionState) {
    state = next
    if (next.version != sentVersion && host.listener != null) host.changed()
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

  private companion object {
    // The most rows an app gets, so a long list costs a key no more than a short one.
    const val SENT_ROWS = 100

    // As KeyEvent.KEYCODE_UNKNOWN.
    const val NO_KEY = 0
    val CLOSED = CompletionState(
      open = false, byHand = false, loading = false, strip = false, count = 0, selected = -1, start = 0, end = 0,
      version = 0, request = 0, requestDelay = 0,
    )
  }
}

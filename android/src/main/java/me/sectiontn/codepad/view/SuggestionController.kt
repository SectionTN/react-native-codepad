package me.sectiontn.codepad.view

import me.sectiontn.codepad.core.CompletionLabels
import me.sectiontn.codepad.core.CompletionRow
import me.sectiontn.codepad.core.CompletionState

/** The colors and the texts of the list. */
class SuggestionLook(val colors: PopupColors, val labels: CompletionLabels)

/** What the popup or the strip draws in one frame. */
internal data class SuggestionFrame(
  val strip: Boolean,
  val count: Int,
  /** -1 without a highlight. */
  val selected: Int,
  /** The text of the only row a list opened by hand has while there is nothing to take, null with items. */
  val message: String?,
  /** Another list than in the last frame, or another font, so it takes its sizes and its side anew. */
  val opens: Boolean,
  /** It was not on the screen, so it comes with its motion. */
  val enters: Boolean,
  /** Something in the list is not as in the last frame. */
  val changed: Boolean,
  /** Nothing but the highlight. */
  val onlyHighlight: Boolean,
  /** The items are others, so the list goes back to its start. */
  val fresh: Boolean,
  /** The highlight moved by other means than the mouse, so its row has to be in view. */
  val follow: Boolean,
)

/** Says when the list the editor draws shows and with what, and what a screen reader hears. Main thread only. */
internal class SuggestionController(private val list: CompletionController, private val screen: Screen) {
  interface Screen {
    /** Another object when a color or a text changed, null without a theme for the list. */
    val look: SuggestionLook?

    /** Whether a strip has its place: always for an app that asked for one, else on a docked keyboard. */
    val stripStands: Boolean

    /** The chip of a snippet stands in the strip's place while no list is open. */
    val chipWaits: Boolean

    /** Whether the caret's row shows, through everything around the editor that scrolls. */
    fun wordInView(): Boolean

    /** Draws the list. False when no row fits. */
    fun show(frame: SuggestionFrame): Boolean

    /** The strip stays after its word. Items that it did not read by then can not be read any more. */
    fun stays()

    /** Moves the list off the screen, then calls [done]. */
    fun close(done: () -> Unit)

    /** Takes the list off the screen at once. */
    fun vanish()

    fun say(text: String)

    fun post(delayMillis: Long, task: Runnable)

    fun cancel(task: Runnable)

    /** Asks for a frame, which calls [draw]. */
    fun wake()
  }

  /** Only an [Open] list gives something to a tap. Until it is [Gone] it takes every touch, so none reaches the text. */
  enum class Phase {
    Gone,
    Open,

    /** A strip between two words. */
    Staying,
    Closing,
  }

  var phase = Phase.Gone
    private set

  // The list as last drawn.
  private var strip = false
  private var look: SuggestionLook? = null
  private var version = -1
  private var start = 0
  private var count = 0
  private var selected = -1
  private var head: List<CompletionRow> = emptyList()
  private var counted = false
  private var said = ""

  // The last list that opened, and whether its answer takes long.
  private var opening: CompletionController.Opening? = null
  private var slow = false

  // What moved the highlight since the last frame.
  private var movedByKey = false
  private var movedByMouse = false

  // The open list still has the sizes of the font before.
  private var resized = false

  private val loading = Runnable {
    slow = true
    screen.wake()
  }
  private val stay = Runnable { close() }

  /** A key moves the highlight, so its row is said. */
  fun keyMoves() {
    movedByKey = true
  }

  /** The editor has another font, which an open list takes in the next frame. */
  fun fontChanged() {
    if (phase == Phase.Open) resized = true else if (phase == Phase.Staying) close()
  }

  /** A mouse is over the row at [index]. */
  fun hover(index: Int) {
    if (phase != Phase.Open || index == selected) return
    movedByMouse = true
    list.highlight(index)
  }

  /** Before each frame of the window while the list is open or on the screen. */
  fun draw() {
    val state = list.current
    if (state.open && state.strip && !screen.stripStands) list.hide()
    if (list.open && update(list.current)) return
    when {
      phase == Phase.Open -> leave()
      phase != Phase.Staying -> Unit
      screen.chipWaits -> vanish()
      list.dismissed || !screen.stripStands -> close()
    }
  }

  /** The editor leaves the window, or draws no list any more. */
  fun stop() {
    screen.cancel(loading)
    vanish()
  }

  // Draws the open list. False when it has nothing to show.
  private fun update(state: CompletionState): Boolean {
    if (opening !== list.opening) opened(state)
    val look = screen.look
    val message = look?.let { messageOf(state, it.labels) }
    if (state.count == 0 && message == null) return false
    // A key must not take a row that nobody sees.
    if (look == null || !screen.wordInView()) {
      list.hide()
      return false
    }
    val changed = state.version != version || look !== this.look
    val head = if (changed) list.head() else head
    val ids = head.map { it.id }
    val before = this.head.map { it.id }
    // An edit in front of the word moves it, another word brings other items.
    val other = state.start != start && ids.none { it in before }
    // The keyboard can go and the list be asked for again in one frame, which turns a strip into a popup.
    val opens = phase != Phase.Open || other || state.strip != strip || resized
    val longer = state.count >= count && ids.size >= before.size && ids.subList(0, before.size) == before
    val enters = phase != Phase.Open && phase != Phase.Staying
    val highlighted = state.selected != selected
    val frame = SuggestionFrame(
      strip = state.strip,
      count = state.count,
      selected = state.selected,
      message = message,
      opens = opens,
      enters = enters,
      changed = changed || opens,
      onlyHighlight = highlighted && !opens && look === this.look && state.count == count && head == this.head,
      fresh = opens || !longer,
      follow = opens || !longer || (highlighted && !movedByMouse),
    )
    if (!screen.show(frame)) {
      list.hide()
      return false
    }
    if (opens) {
      phase = Phase.Open
      resized = false
      screen.cancel(stay)
      counted = false
      said = ""
    }
    speak(state, message, look.labels)
    strip = state.strip
    this.look = look
    version = state.version
    start = state.start
    count = state.count
    selected = state.selected
    this.head = head
    movedByKey = false
    movedByMouse = false
    return true
  }

  private fun opened(state: CompletionState) {
    opening = list.opening
    slow = false
    screen.cancel(loading)
    if (state.byHand && state.count == 0) screen.post(LOADING_MS, loading)
  }

  // What a list opened by hand says while it has no items. A letter typed since asked for nothing.
  private fun messageOf(state: CompletionState, labels: CompletionLabels): String? {
    val opening = list.opening
    if (state.count > 0 || !state.byHand || state.start != opening.start || state.end != opening.end) return null
    val text = if (!state.loading) labels.empty else if (slow) labels.loading else ""
    return text.ifEmpty { null }
  }

  private fun speak(state: CompletionState, message: String?, labels: CompletionLabels) {
    if (message != null) {
      say(message)
    } else if (!counted) {
      counted = true
      say(labels.count(state.count))
    } else if (movedByKey && state.selected != selected) {
      list.rowAt(state.selected)?.let { say(SuggestionText.name(it, labels)) }
    }
  }

  private fun say(text: String) {
    if (text == said) return
    said = text
    screen.say(text)
  }

  // The list closed in the core. A strip stays a moment, unless the person sent it away or something takes its place.
  private fun leave() {
    look = null
    version = -1
    selected = -1
    head = emptyList()
    movedByKey = false
    movedByMouse = false
    say("")
    if (strip && screen.chipWaits) {
      vanish()
    } else if (strip && !list.dismissed && screen.stripStands && !resized) {
      phase = Phase.Staying
      screen.stays()
      screen.post(STAY_MS, stay)
    } else {
      close()
    }
  }

  private fun close() {
    screen.cancel(stay)
    phase = Phase.Closing
    screen.close { if (phase == Phase.Closing) vanish() }
  }

  private fun vanish() {
    screen.cancel(stay)
    phase = Phase.Gone
    screen.vanish()
  }

  companion object {
    /** How long a list opened by hand waits for an answer before it says that it loads. */
    const val LOADING_MS = 300L

    /** How long a strip stays after the last match, so that it does not blink between two words. */
    const val STAY_MS = 600L
  }
}

package me.sectiontn.codepad.core

import me.sectiontn.codepad.syntax.CoreNative

data class CompletionConfig(
  val enabled: Boolean = false,
  /** Names in the file and the language's words. */
  val builtIn: Boolean = true,
  /** The app answers requests. */
  val provider: Boolean = false,
  /** The characters that ask the provider right away. */
  val triggerCharacters: String = "",
  val minLength: Int = 2,
  /** What draws the list. The core does not read it. */
  val display: CompletionDisplay = CompletionDisplay.App,
  val labels: CompletionLabels = CompletionLabels(),
)

/** With [App] the app draws the list, which JavaScript calls none. */
enum class CompletionDisplay { Auto, Popup, Strip, App }

/** The texts of the list, empty while the app draws it. */
data class CompletionLabels(
  val loading: String = "",
  val empty: String = "",
  /** What a screen reader says for 1 to 100 suggestions. */
  val counts: List<String> = emptyList(),
  /** What it says for a kind, in the order of [CompletionKind]. */
  val kinds: List<String> = emptyList(),
  /** The chip on the keyboard while a snippet goes on, [done] when the next move ends it. */
  val next: String = "",
  val done: String = "",
) {
  fun kind(kind: CompletionKind): String = kinds.getOrElse(kind.ordinal) { "" }

  /** Above 100 the number takes the place of each 100 in the last text, in the digits of that text. */
  fun count(n: Int): String {
    if (n <= COUNTED) return counts.getOrElse(n - 1) { "" }
    return DIGITS.replace(counts.getOrElse(COUNTED - 1) { "" }) { run -> numberFor(run.value, n) }
  }

  // The run itself when it is not a 100 in the digits of one script.
  private fun numberFor(run: String, n: Int): String {
    val first = run.codePointAt(0)
    val zero = first - Character.digit(first, 10)
    val value = StringBuilder()
    var at = 0
    while (at < run.length) {
      val point = run.codePointAt(at)
      if (point - zero !in 0..9) return run
      value.append(point - zero)
      at += Character.charCount(point)
    }
    if (value.trimStart('0').toString() != "$COUNTED") return run
    return buildString { for (digit in "$n") appendCodePoint(zero + (digit - '0')) }
  }

  private companion object {
    const val COUNTED = 100
    val DIGITS = Regex("""\p{Nd}+""")
  }
}

/** What the keyboard and the screen look like at a sync, as bits. */
object CompletionFlags {
  /** A keyboard or `typeText` made the edits since the last sync. */
  const val TYPED = 1
  const val ON_SCREEN = 2
  /** The keyboard composes text that is no word of the code. */
  const val SUSPENDED = 4
  /** A list opened now is drawn as a strip. */
  const val STRIP = 8
}

/** The list as the core has it. While [open] is false only [loading], [version] and the request say something. */
data class CompletionState(
  val open: Boolean,
  val byHand: Boolean,
  val loading: Boolean,
  val strip: Boolean,
  val count: Int,
  /** -1 without a highlight. */
  val selected: Int,
  val start: Int,
  val end: Int,
  /** Moves whenever something to draw changes. */
  val version: Int,
  /** The provider request to send, 0 for none. */
  val request: Int,
  /** Milliseconds to wait before [Completions.request]. */
  val requestDelay: Int,
)

enum class CompletionKey { Up, Down, PageUp, PageDown, Tab, Enter, Escape }

enum class CompletionKeyResult {
  /** The key does what it does without a list. */
  Pass,
  Handled,
  /** End the keyboard's word, then accept. */
  Accept,
}

enum class CompletionSource { Provider, Name, Word }

enum class CompletionKind { Function, Method, Variable, Constant, Property, Class, Type, Module, Keyword, Snippet, Text }

data class CompletionRow(
  val id: Int,
  val source: CompletionSource,
  val kind: CompletionKind,
  /** Its place in the provider's answer, -1 for another source. */
  val index: Int,
  val label: String,
  val detail: String,
  /** The offsets in [label] that the typed letters matched. */
  val matched: List<Int>,
)

data class CompletionRequest(
  val id: Int,
  /** The part of the word in front of the caret, while [range] is the whole word. */
  val word: String,
  val range: Range,
  val position: Position,
  val inside: Inside,
  val reason: Reason,
  val revision: Int,
  /** The language at the caret, null without one. */
  val languageId: String?,
) {
  enum class Inside { Code, String, Comment, Text }

  enum class Reason { Typing, Character, Manual }
}

/** The side of the caret's line the popup is on. */
enum class CompletionSide { Unplaced, Below, Above }

/** What the popup goes around and into, in dp of the window with their fractions. */
data class CompletionSpace(
  /** The left edge of the word, in right-to-left text too. */
  val wordX: Double,
  /** The line is all the rows the word is on when it wraps. */
  val lineTop: Double,
  val lineBottom: Double,
  /** The free area: inside the safe area, above the keyboard and its offset. */
  val left: Double,
  val top: Double,
  val right: Double,
  val bottom: Double,
  /** Whole pixels of the screen, so that the last row is not cut. */
  val rowHeight: Double,
  /** What the rows want, held to 180 to 420 and to the free width less 16. */
  val width: Double,
  /** From the popup's left edge to a label, the same while the list is open. */
  val labelInset: Double,
  val rows: Int,
  /** The side of the last box while the list is open. */
  val side: CompletionSide = CompletionSide.Unplaced,
  /** The width of the last box while the list is open. */
  val lastWidth: Double = 0.0,
)

/** Where the popup goes, in dp of the window: 4 from the line and 8 inside the free area, less where a row fits only so. */
data class CompletionBox(
  val x: Double,
  val y: Double,
  /** Of the rows, so a border goes outside. */
  val width: Double,
  /** 0 for a list with rows means no room, for a view that has its size, and the list has to close. */
  val height: Double,
  val side: CompletionSide,
  /** The visible rows. */
  val rows: Int,
) {
  companion object {
    /** Not rounded. To draw it, round the edge at the line to pixels and count the rows from there. */
    fun fit(space: CompletionSpace): CompletionBox {
      // In the field order of cp_completion_box_in.
      val lengths = with(space) {
        doubleArrayOf(wordX, lineTop, lineBottom, left, top, right, bottom, rowHeight, width, labelInset, lastWidth)
      }
      val place = DoubleArray(4)
      val counts = IntArray(2)
      CoreNative.completionFitBox(lengths, space.rows, space.side.ordinal, place, counts)
      return CompletionBox(place[0], place[1], place[2], place[3], CompletionSide.entries[counts[0]], counts[1])
    }
  }
}

/** The suggestions for the word at the caret of one editor, kept in the core. Main thread only. */
class Completions internal constructor(private val core: EditorCore) {
  private val raw = IntArray(STATE_INTS)
  // What rows reads into, empty until a list opens and grown when more is asked for.
  private var ints = IntArray(0)
  private var units = CharArray(0)
  private val unitCount = IntArray(1)

  fun configure(config: CompletionConfig) = CoreNative.completionConfigure(
    core.handle(), config.enabled, config.builtIn, config.provider, config.minLength, config.triggerCharacters,
  )

  /** Once after each batch of edits, selection moves, and each snapshot, and after a call below that changes the list. */
  fun sync(snapshot: Long, flags: Int): CompletionState {
    CoreNative.completionSync(core.handle(), snapshot, flags, raw)
    return state()
  }

  /** Opens the list at the caret, on an empty word too. */
  fun show(snapshot: Long, flags: Int): CompletionState {
    CoreNative.completionShow(core.handle(), snapshot, flags, raw)
    return state()
  }

  /** Closed until the next word. */
  fun hide() = CoreNative.completionHide(core.handle())

  /** -1 for no highlight. */
  fun select(index: Int) = CoreNative.completionSelect(core.handle(), index)

  fun key(key: CompletionKey, flags: Int): CompletionKeyResult =
    CompletionKeyResult.entries[CoreNative.completionKey(core.handle(), key.ordinal, flags)]

  /** [id] is a row's id, -1 for the highlighted row, or the first one without a highlight. */
  fun accept(id: Int = -1): Boolean = core.acceptCompletion(id)

  fun rows(first: Int, count: Int): List<CompletionRow> {
    var size = CoreNative.completionRows(core.handle(), first, count, ints, units, unitCount)
    if (size > ints.size || unitCount[0] > units.size) {
      if (size > ints.size) ints = IntArray(maxOf(size, ints.size * 2))
      if (unitCount[0] > units.size) units = CharArray(maxOf(unitCount[0], units.size * 2))
      size = CoreNative.completionRows(core.handle(), first, count, ints, units, unitCount)
    }
    val rows = ArrayList<CompletionRow>()
    var at = 0
    var offset = 0
    fun take(length: Int): String = String(units, offset, length).also { offset += length }
    while (at < size) {
      val matched = at + ROW_INTS
      val end = matched + ints[at + 6]
      rows.add(
        CompletionRow(
          id = ints[at],
          source = CompletionSource.entries[ints[at + 1]],
          kind = CompletionKind.entries[ints[at + 2]],
          index = ints[at + 3],
          label = take(ints[at + 4]),
          detail = take(ints[at + 5]),
          matched = ints.slice(matched until end),
        ),
      )
      at = end
    }
    return rows
  }

  /** What to ask the provider, or null when nobody waits for [id] any more. The answer's ranges belong to the text now. */
  fun request(id: Int): CompletionRequest? {
    val out = IntArray(REQUEST_INTS)
    val language = LongArray(1)
    if (!CoreNative.completionRequest(core.handle(), id, out, language)) return null
    val range = Range(out[0], out[1])
    val caret = core.document.positionToOffset(out[2], out[3])
    return CompletionRequest(
      id = id,
      word = core.document.text(range.start, caret),
      range = range,
      position = Position(out[2], out[3]),
      inside = CompletionRequest.Inside.entries[out[4]],
      reason = CompletionRequest.Reason.entries[out[5]],
      revision = out[6],
      languageId = if (language[0] == 0L) null else CoreNative.languageId(language[0]),
    )
  }

  /** As `cp_completion_answer` takes them. False when nobody waits for [id], they are malformed or the editor is closed. */
  fun answer(id: Int, items: IntArray, text: String, incomplete: Boolean): Boolean =
    core.isOpen && CoreNative.completionAnswer(core.handle(), id, items, text, incomplete)

  private fun state() = CompletionState(
    open = raw[0] != 0,
    byHand = raw[1] != 0,
    loading = raw[2] != 0,
    strip = raw[3] != 0,
    count = raw[4],
    selected = raw[5],
    start = raw[6],
    end = raw[7],
    version = raw[8],
    request = raw[9],
    requestDelay = raw[10],
  )

  private companion object {
    // The ints of cp_completion_state, of a row before its matched offsets, and of a request.
    const val STATE_INTS = 11
    const val ROW_INTS = 7
    const val REQUEST_INTS = 7
  }
}

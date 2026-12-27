package me.sectiontn.codepad.view

import me.sectiontn.codepad.core.CompletionConfig
import me.sectiontn.codepad.core.CompletionKind
import me.sectiontn.codepad.core.CompletionRequest
import me.sectiontn.codepad.core.EditorCore
import me.sectiontn.codepad.input.ComposedText
import me.sectiontn.codepad.input.ImeSession

/** An editor with its suggestion list, driven as the view drives it, on a clock and a task queue of its own. */
internal class CompletionHarness(text: String = "", config: CompletionConfig = CompletionConfig(enabled = true)) : CompletionController.Host {
  var now = 1_000L
    private set
  val core = EditorCore(text) { now }
  val ime = ImeSession(core)
  val list = CompletionController(core, this)

  /** Every request the app got with the text before the caret. Null says that nobody waits any more. */
  val requests = ArrayList<Pair<CompletionRequest, String>?>()
  private val lists = ArrayList<CompletionList>()
  private val tasks = ArrayList<Pair<Long, Runnable>>()
  val posted: Int get() = tasks.size
  var lastTask: Runnable? = null
    private set

  var listens = true
  /** A list that opens now is drawn as a strip. */
  var asStrip = false
  /** Where the view draws offset 0, null for a line it does not draw. */
  var origin: Pair<Float, Float>? = 40f to 10f
  var placesRead = 0
  var framesAsked = 0
  /** Each sync reads the snapshot once. */
  var syncs = 0
  /** The keyboard's language is one it converts to. */
  var converts = false
  private val composed = ComposedText { converts }

  init {
    core.onChange = { _, _ -> list.touch() }
    core.onSelectionChange = { list.touch() }
    list.configure(config)
    core.setSelection(text.length, text.length)
    list.flush()
    syncs = 0
  }

  override val snapshot: Long
    get() {
      syncs++
      return 0L
    }
  override val batching: Boolean get() = ime.batchDepth > 0
  override val listener: ((CompletionList) -> Unit)? get() = if (listens) { l -> lists.add(l) } else null

  override fun suspended(): Boolean = composed.suspends(ime.composing?.let { core.document.text(it.start, it.end) })

  override fun post(delayMillis: Long, task: Runnable) {
    tasks.add(now + delayMillis to task)
    lastTask = task
  }

  override fun cancel(task: Runnable) {
    tasks.removeAll { it.second === task }
  }

  override fun request(request: CompletionRequest, textBefore: String) {
    requests.add(request to textBefore)
  }

  override fun dropRequest() {
    requests.add(null)
  }

  override fun strip(): Boolean = asStrip

  override fun placeAt(offset: Int): CompletionPlace? {
    placesRead++
    return origin?.let { (x, y) -> CompletionPlace(x + offset * 8, y, 1f, 20f) }
  }

  override fun changed() {
    framesAsked++
  }

  fun pass(millis: Long) {
    now += millis
    while (true) {
      val due = tasks.firstOrNull { it.first <= now } ?: return
      tasks.remove(due)
      due.second.run()
    }
  }

  /** One key per letter, from a hardware keyboard unless [onScreen]. */
  fun type(letters: String, onScreen: Boolean = false) {
    for (letter in letters) {
      list.onScreen = onScreen
      input { core.typeText(letter.toString()) }
    }
  }

  fun input(typed: Boolean = true, block: () -> Unit) {
    list.beginInput()
    try {
      block()
    } finally {
      list.endInput(typed)
    }
  }

  /** The provider's answer to its last request. */
  fun answer(vararg labels: String) {
    val id = requests.last { it != null }!!.first.id
    val items = labels.flatMap { listOf(it.length, -1, -1, -1, -1, CompletionKind.Text.ordinal, 0, -1, -1, 0) }
    list.answer(id, items.toIntArray(), labels.joinToString(""), false)
  }

  /** What the frame after it sends, null for nothing. */
  fun event(): CompletionList? {
    lists.clear()
    list.flush()
    list.report()
    return lists.singleOrNull()
  }
}

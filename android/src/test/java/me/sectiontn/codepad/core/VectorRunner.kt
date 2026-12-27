package me.sectiontn.codepad.core

import me.sectiontn.codepad.layout.Viewport
import me.sectiontn.codepad.syntax.CoreNative
import me.sectiontn.codepad.syntax.HostHooks
import me.sectiontn.codepad.syntax.TestEngine
import me.sectiontn.codepad.view.SuggestionLayout
import me.sectiontn.codepad.view.SuggestionText
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail

class VectorRunner(private val case: JSONObject) {
  private var now = 0L
  private val core = EditorCore(case.optString("text", ""), clock = { now })
  private val changes = ArrayList<Pair<Change, ChangeOrigin>>()
  private var lastResult: Any? = null
  private var lastError: String? = null

  // Created by the first layout op and attached to the editor, which keeps its rows in step.
  private var viewport: Viewport? = null
  private var anchor: Viewport.Anchor? = null
  private var widthChanged = false

  // The flags the ops keep, the last state, the request the last op made and every id asked for so far.
  private var completionFlags = 0
  private var completionState: CompletionState? = null
  private var asked: CompletionRequest? = null
  private var askedDelay = 0
  private val askedIds = ArrayList<Int>()
  private var keyResult: CompletionKeyResult? = null
  // The id of the row the press op put a finger on, and the version of the list before the op.
  private var pressedId = -1
  private var versionBefore = 0
  private var snippetBefore = 0
  // The next popup op starts from its side and width, as a view does while its list is open.
  private var box: CompletionBox? = null

  // Made by the language op.
  private val engine = object : AutoCloseable {
    private var attached: TestEngine? = null

    fun attach(grammar: String) {
      attached = TestEngine(core, grammar)
      settle()
    }

    fun settle() {
      attached?.settle()
    }

    val snapshot: Long get() = attached?.latest?.pointer ?: 0L

    override fun close() {
      attached?.close()
      HostHooks.setIndentCap(Long.MIN_VALUE)
    }
  }

  init {
    core.onChange = { change, origin -> changes.add(change to origin) }
  }

  private fun layout(op: JSONObject) {
    val vp = viewport ?: Viewport().also {
      it.attach(core)
      viewport = it
    }
    val before = vp.textAreaWidth
    val insets = op.getJSONArray("insets")
    vp.rowHeight = op.getInt("rowHeight")
    vp.gutterWidth = op.getInt("gutter")
    vp.textPadding = op.getInt("padding")
    vp.wrap = op.getBoolean("wrap")
    vp.resize(op.getInt("width"), op.getInt("height"))
    vp.setInsets(insets.getInt(0), insets.getInt(1), insets.getInt(2), insets.getInt(3))
    widthChanged = vp.textAreaWidth != before
  }

  fun run() {
    // A pending case pins behavior the engine does not have yet.
    case.optString("pending").takeIf { it.isNotEmpty() }?.let {
      println("pending (${it}): ${case.optString("name")}")
      return
    }
    val ops = case.optJSONArray("ops") ?: JSONArray()
    // No limit, so a busy machine gives the same answers.
    HostHooks.setIndentCap(0)
    engine.use {
      for (i in 0 until ops.length()) {
        val op = ops.getJSONObject(i)
        lastResult = null
        lastError = null
        asked = null
        keyResult = null
        versionBefore = completionState?.version ?: 0
        snippetBefore = core.snippets.state.version
        apply(op)
        op.optJSONObject("expect")?.let { check(it, "after op ${i + 1} (${op.getString("op")})") }
      }
      case.optJSONObject("expect")?.let { check(it, "at end") }
    }
  }

  private fun apply(op: JSONObject) {
    when (val name = op.getString("op")) {
      "replace" -> {
        val origin = ChangeOrigin.valueOf(op.optString("origin", "api").replaceFirstChar(Char::uppercase))
        core.replace(op.getInt("start"), op.getInt("end"), op.getString("text"), origin)
      }
      "setSelection" -> core.setSelection(op.getInt("anchor"), op.getInt("head"))
      "selectAll" -> core.selectAll()
      "move" -> core.move(unitOf(op.getString("unit")), op.getInt("dir") > 0, op.optBoolean("extend", false))
      "selectWord" -> core.selectWordAt(op.getInt("offset"))
      "type" -> core.typeText(op.getString("text"))
      "insertText" -> core.insertText(repeated(op))
      "setText" -> core.setText(op.getString("text"), op.optBoolean("keepHistory", false))
      "backspace" -> core.backspace()
      "delete" -> core.delete()
      "undo" -> lastResult = core.undo()
      "redo" -> lastResult = core.redo()
      "enter" -> core.insertNewline()
      "language" -> engine.attach(op.getString("grammar"))
      "settle" -> engine.settle()
      "indentCap" -> HostHooks.setIndentCap(op.getLong("micros"))
      // One call per character, as a keyboard sends them.
      "keys" -> op.getString("text").forEach { core.typeText(it.toString()) }
      "indentParses" -> lastResult = CoreNative.editorIndentStats(core.document.handle)[0].toInt()
      "tab" -> core.tab()
      "shiftTab" -> core.shiftTab()
      "indent" -> core.indent()
      "outdent" -> core.outdent()
      "bracketMatch" -> lastResult = core.bracketMatch(0L)
      "search" -> try {
        core.setSearch(SearchQuery(op.getString("text"), op.optBoolean("regex", false), op.optBoolean("caseSensitive", false), op.optBoolean("wholeWord", false)))
        core.ensureMatches()
        lastResult = core.matchCount
      } catch (e: IllegalArgumentException) {
        lastError = e.message ?: "invalid"
      }
      "findNext" -> lastResult = core.findNext()
      "findPrevious" -> lastResult = core.findPrevious()
      "replaceCurrent" -> lastResult = core.replaceCurrent(op.getString("text"))
      "replaceAll" -> lastResult = core.replaceAll(repeated(op))
      "clearSearch" -> core.clearSearch()
      "config" -> core.settings = core.settings.copy(
        tabSize = op.optInt("tabSize", core.settings.tabSize),
        insertSpaces = op.optBoolean("insertSpaces", core.settings.insertSpaces),
        autoIndent = op.optBoolean("autoIndent", core.settings.autoIndent),
        autoCloseBrackets = op.optBoolean("autoCloseBrackets", core.settings.autoCloseBrackets),
      )
      "offsetToPosition" -> lastResult = core.document.offsetToPosition(op.getInt("offset"))
      "positionToOffset" -> lastResult = core.document.positionToOffset(op.getInt("line"), op.getInt("column"))
      "getLine" -> lastResult = core.document.line(op.getInt("index")).toString()
      "wait" -> now += op.getLong("ms")
      "decorate" -> {
        val arr = op.getJSONArray("items")
        val items = (0 until arr.length()).map { i -> decorationOf(arr.getJSONObject(i)) }
        core.setDecorations(items, op.optInt("revision", -1))
      }
      "layout" -> layout(op)
      "measure" -> measuredLines(op).forEach { (line, rows, width) -> viewport!!.measured(line, rows, width) }
      "draw" -> {
        val vp = viewport!!
        val lines = measuredLines(op)
        val (first, last) = vp.firstVisibleLine() to vp.lastVisibleLine()
        vp.beginDraw(checksCalls = true)
        lastResult = vp.measure(lines.flatten().toIntArray(), lines.size, first, last)
        vp.endDraw()
      }
      "scrollTo" -> lastResult = viewport!!.scrollTo(op.getInt("x"), op.getInt("y"))
      "scrollBy" -> lastResult = viewport!!.scrollBy(op.getInt("dx"), op.getInt("dy"))
      "reveal" -> lastResult = viewport!!.reveal(op.getInt("left"), op.getInt("top"), op.getInt("right"), op.getInt("bottom"))
      "pageReveal" -> {
        val row = op.getJSONArray("row")
        val visible = op.getJSONArray("visible")
        val range = op.getJSONArray("range")
        lastResult = CoreNative.pageRevealDelta(
          row.getInt(0), row.getInt(1), visible.getInt(0), visible.getInt(1), op.getInt("keyboardTop"), op.getInt("offset"),
          range.getInt(0), range.getInt(1),
        )
      }
      "anchor" -> anchor = viewport!!.anchor()
      "restore" -> viewport!!.restore(anchor!!)
      "resetRows" -> viewport!!.resetRows()
      "completions" -> {
        core.completions.configure(
          CompletionConfig(
            enabled = op.optBoolean("enabled", true),
            builtIn = op.optBoolean("builtIn", false),
            provider = op.optBoolean("provider", false),
            triggerCharacters = op.optString("signs", ""),
            minLength = op.optInt("minLength", 2),
          ),
        )
        syncCompletions()
      }
      "typed" -> op.getString("text").codePoints().forEach {
        core.typeText(String(Character.toChars(it)))
        syncCompletions(CompletionFlags.TYPED)
      }
      "compose" -> {
        compose(op.getInt("start"), op.getInt("end"), op.getString("text"), op.optBoolean("whole", false))
        syncCompletions(CompletionFlags.TYPED)
      }
      "sync" -> {
        keepCompletionFlags(op)
        var flags = if (op.optBoolean("typed", false)) CompletionFlags.TYPED else 0
        if (op.optBoolean("suspended", false)) flags = flags or CompletionFlags.SUSPENDED
        syncCompletions(flags)
      }
      "show" -> took(core.completions.show(engine.snapshot, completionFlags))
      "hide" -> {
        core.completions.hide()
        syncCompletions()
      }
      "select" -> {
        core.completions.select(op.getInt("row"))
        syncCompletions()
      }
      "key" -> {
        val key = CompletionKey.valueOf(op.getString("key").replaceFirstChar(Char::uppercase))
        keyResult = core.completions.key(key, if (op.optBoolean("onScreen", false)) CompletionFlags.ON_SCREEN else 0)
        syncCompletions()
      }
      "popup" -> popup(op)
      "countLabel" -> {
        val template = if (op.has("template")) op.getString("template") else null
        val n = op.getInt("n")
        val counts = ArrayList<String>()
        if (template != null) for (of in 1..100) counts.add(template.replace("#", "$of"))
        if (op.has("own")) counts[minOf(n, 100) - 1] = op.getString("own")
        lastResult = CompletionLabels(counts = counts).count(n)
      }
      "labelRuns" -> {
        val label = op.getString("label")
        val matched = op.getJSONArray("matched").let { array -> List(array.length()) { array.getInt(it) } }
        val drawn = StringBuilder(label)
        for (run in SuggestionText.matchedRuns(label, matched).asReversed()) drawn.insert(run.end, "]").insert(run.start, "[")
        lastResult = drawn.toString()
      }
      "scrollToRow" -> lastResult = SuggestionLayout.scrollToRow(
        op.getInt("at"), op.getInt("row"), op.getInt("from"), op.getInt("rows"), op.getInt("rowHeight"), op.getInt("height"),
      )
      "kindLabel" -> {
        val kinds = op.getJSONArray("kinds").let { array -> List(array.length()) { array.getString(it) } }
        val kind = CompletionKind.valueOf(op.getString("kind").replaceFirstChar(Char::uppercase))
        lastResult = CompletionLabels(kinds = kinds).kind(kind)
      }
      // A finger goes down on a row. An accept with pressed is the same finger going up.
      "press" -> pressedId = core.completions.rows(op.getInt("row"), 1)[0].id
      "accept" -> {
        val id = if (op.has("row")) core.completions.rows(op.getInt("row"), 1)[0].id else -1
        lastResult = core.completions.accept(if (op.optBoolean("pressed", false)) pressedId else id)
        // The views accept as input.
        syncCompletions(CompletionFlags.TYPED)
      }
      "answer" -> {
        val (items, text) = packAnswer(op.optJSONArray("items") ?: JSONArray())
        val id = if (op.has("request")) askedIds[op.getInt("request")] else askedIds.lastOrNull() ?: 0
        lastResult = core.completions.answer(id, items, text, op.optBoolean("incomplete", false))
        syncCompletions()
      }
      // Opens the list by hand and takes the one row of the answer.
      "snippet" -> {
        core.completions.configure(CompletionConfig(enabled = true, builtIn = false, provider = true))
        took(core.completions.show(engine.snapshot, completionFlags))
        val item = JSONObject().put("label", "x").put("insert", op.getString("text")).put("snippet", true)
        val (items, text) = packAnswer(JSONArray().put(item.put("filter", asked?.word)))
        val answered = core.completions.answer(askedIds.lastOrNull() ?: 0, items, text, false)
        assertTrue("nobody waits for the snippet", answered)
        lastResult = core.completions.accept()
        syncCompletions(CompletionFlags.TYPED)
      }
      "next" -> lastResult = core.snippets.move(true)
      "previous" -> lastResult = core.snippets.move(false)
      "endSnippet" -> core.snippets.end()
      else -> fail("op not implemented: $name")
    }
  }

  // The op's text, times over for one too long to write out.
  private fun repeated(op: JSONObject): String = op.getString("text").repeat(op.optInt("times", 1))

  // The on-screen keyboard and the strip stay as the last sync op set them.
  private fun keepCompletionFlags(op: JSONObject) {
    completionFlags = if (op.optBoolean("onScreen", false)) CompletionFlags.ON_SCREEN else 0
    if (op.optBoolean("strip", false)) completionFlags = completionFlags or CompletionFlags.STRIP
  }

  private fun syncCompletions(flags: Int = 0) = took(core.completions.sync(engine.snapshot, completionFlags or flags))

  // A request is made as soon as the state names it, with no delay.
  private fun took(state: CompletionState) {
    completionState = state
    if (state.request == 0 || state.request == askedIds.lastOrNull()) return
    askedIds.add(state.request)
    asked = core.completions.request(state.request)
    askedDelay = state.requestDelay
  }

  // What the keyboard sessions send for a composed word: only the part that differs, or the whole word as from Safari.
  private fun compose(start: Int, end: Int, text: String, whole: Boolean) {
    val old = core.document.text(start, end)
    val head = if (whole) 0 else old.commonPrefixWith(text).length
    val tail = if (whole) 0 else old.drop(head).commonSuffixWith(text.drop(head)).length
    if (old != text) core.inputReplace(start + head, end - tail, text.substring(head, text.length - tail))
    core.setSelection(start + text.length, start + text.length)
  }

  private fun popup(op: JSONObject) {
    val line = op.getJSONArray("line")
    val free = op.getJSONArray("free")
    val last = if (op.optBoolean("opens", false)) null else box
    box = CompletionBox.fit(
      CompletionSpace(
        wordX = op.getDouble("word"),
        lineTop = line.getDouble(0),
        lineBottom = line.getDouble(1),
        left = free.getDouble(0),
        top = free.getDouble(1),
        right = free.getDouble(2),
        bottom = free.getDouble(3),
        rowHeight = op.getDouble("row"),
        width = op.getDouble("width"),
        labelInset = op.getDouble("inset"),
        rows = op.getInt("rows"),
        side = if (op.has("side")) sideOf(op.getString("side")) else last?.side ?: CompletionSide.Unplaced,
        lastWidth = last?.width ?: 0.0,
      ),
    )
  }

  private fun sideOf(name: String): CompletionSide = when (name) {
    "none" -> CompletionSide.Unplaced
    "below" -> CompletionSide.Below
    "above" -> CompletionSide.Above
    else -> error("unknown side $name")
  }

  // The buffer cp_completion_answer reads.
  private fun packAnswer(list: JSONArray): Pair<IntArray, String> {
    val items = ArrayList<Int>()
    val text = StringBuilder()
    fun add(value: Any?): Int {
      if (value !is String) return -1
      text.append(value)
      return value.length
    }
    for (i in 0 until list.length()) {
      val o = list.getJSONObject(i)
      for (key in listOf("label", "insert", "detail", "filter", "sort")) items.add(add(o.opt(key)))
      val range = o.optJSONArray("range")
      val extra = o.optJSONArray("extra") ?: JSONArray()
      items.addAll(listOf(o.optInt("kind", CompletionKind.Text.ordinal), if (o.optBoolean("snippet", false)) 1 else 0))
      items.addAll(listOf(range?.getInt(0) ?: -1, range?.getInt(1) ?: -1, extra.length()))
      for (j in 0 until extra.length()) {
        val e = extra.getJSONArray(j)
        items.addAll(listOf(e.getInt(0), e.getInt(1), add(e.getString(2))))
      }
    }
    return items.toIntArray() to text.toString()
  }

  private fun unitOf(name: String): TextMovement.Unit = when (name) {
    "char" -> TextMovement.Unit.Char
    "word" -> TextMovement.Unit.Word
    "lineStart" -> TextMovement.Unit.LineStart
    "lineEnd" -> TextMovement.Unit.LineEnd
    "docStart" -> TextMovement.Unit.DocStart
    "docEnd" -> TextMovement.Unit.DocEnd
    else -> error("unknown unit $name")
  }

  private fun decorationOf(o: JSONObject): Decoration = when (val kind = o.getString("kind")) {
    "underline" -> Underline(o.getInt("start"), o.getInt("end"), 0, UnderlineStyle.Solid, o.optDouble("thickness", 1.0).toFloat(), 2f)
    "gap" -> Gap(o.getInt("line"), o.getInt("rows"))
    "lineBackground" -> LineBackground(o.getInt("line"), 0)
    else -> error("unknown decoration kind $kind")
  }

  // Only what mapping changes: kind and range, or kind, line and rows.
  private fun describe(d: Decoration): String = when (d) {
    is Underline -> "underline ${d.start} ${d.end}"
    is Gap -> "gap ${d.line} ${d.rows}"
    is LineBackground -> "lineBackground ${d.line}"
  }

  private fun check(expect: JSONObject, where: String) {
    if (expect.has("decorations")) {
      val arr = expect.getJSONArray("decorations")
      val expected = (0 until arr.length()).map { describe(decorationOf(arr.getJSONObject(it))) }
      assertEquals("decorations $where", expected, core.decorations.items.map(::describe))
    }
    if (expect.has("gapRows")) {
      val o = expect.getJSONObject("gapRows")
      assertEquals("gapRows $where", o.keys().asSequence().associate { it.toInt() to o.getInt(it) }, core.decorations.gapRows())
    }
    if (expect.has("box")) {
      val a = expect.getJSONArray("box")
      val at = box!!
      val place = doubleArrayOf(at.x, at.y, at.width, at.height)
      assertArrayEquals("box $where", DoubleArray(a.length()) { a.getDouble(it) }, place, 1e-5)
      assertEquals("side $where", sideOf(expect.getString("side")), at.side)
      assertEquals("shown $where", expect.getInt("shown"), at.rows)
    }
    val doc = core.document
    if (expect.has("text")) assertEquals("text $where", expect.getString("text"), doc.text())
    if (expect.has("length")) assertEquals("length $where", expect.getInt("length"), doc.length)
    if (expect.has("lineCount")) assertEquals("lineCount $where", expect.getInt("lineCount"), doc.lineCount)
    if (expect.has("revision")) assertEquals("revision $where", expect.getInt("revision"), doc.revision)
    if (expect.has("selection")) {
      val s = expect.getJSONObject("selection")
      assertEquals("selection $where", Selection(s.getInt("anchor"), s.getInt("head")), core.selection)
    }
    if (expect.has("position")) {
      val p = expect.getJSONObject("position")
      assertEquals("position $where", Position(p.getInt("line"), p.getInt("column")), lastResult)
    }
    if (expect.has("canUndo")) assertEquals("canUndo $where", expect.getBoolean("canUndo"), core.canUndo)
    if (expect.has("canRedo")) assertEquals("canRedo $where", expect.getBoolean("canRedo"), core.canRedo)
    if (expect.has("offset")) assertEquals("offset $where", expect.getInt("offset"), lastResult)
    if (expect.has("line")) assertEquals("line $where", expect.getString("line"), lastResult)
    if (expect.has("matches")) {
      val arr = expect.getJSONArray("matches")
      val expected = IntArray(arr.length() * 2) { i -> arr.getJSONArray(i / 2).getInt(i % 2) }
      assertArrayEquals("matches $where", expected, core.matches)
    }
    if (expect.has("found")) {
      if (expect.isNull("found")) assertNull("found $where", lastResult)
      else {
        val f = expect.getJSONObject("found")
        assertEquals("found $where", EditorCore.SearchHit(f.getInt("index"), f.getInt("total")), lastResult)
      }
    }
    if (expect.has("result")) assertEquals("result $where", expect.get("result"), lastResult)
    if (expect.has("limited")) assertEquals("limited $where", expect.getBoolean("limited"), core.matchLimited)
    if (expect.has("brackets")) {
      if (expect.isNull("brackets")) assertNull("brackets $where", lastResult)
      else {
        val arr = expect.getJSONArray("brackets")
        assertEquals("brackets $where", listOf(arr.getInt(0), arr.getInt(1)), (lastResult as IntArray?)?.toList())
      }
    }
    if (expect.has("changes")) {
      val list = expect.getJSONArray("changes")
      assertEquals("change count $where", list.length(), changes.size)
      for (i in 0 until list.length()) {
        val e = list.getJSONObject(i)
        val (c, origin) = changes[i]
        assertEquals("change $i start $where", e.getInt("start"), c.start)
        assertEquals("change $i end $where", e.getInt("end"), c.end)
        assertEquals("change $i text $where", e.getString("text"), c.inserted)
        assertEquals("change $i origin $where", e.getString("origin"), origin.name.lowercase())
      }
    }
    if (expect.has("error")) {
      if (expect.getBoolean("error")) assertEquals("error expected $where", true, lastError != null)
      else assertNull("no error expected $where", lastError)
    }
    checkSnippet(expect, where)
    checkLayout(expect, where)
    checkCompletions(expect, where)
  }

  // stop is the current one or null, stops the ranges and flags of all: c for current, = for its copies, 0 for the last.
  private fun checkSnippet(expect: JSONObject, where: String) {
    val state = core.snippets.state
    fun list(key: String) = expect.optJSONArray(key)?.let { a -> (0 until a.length()).map { a.get(it) } }
    if (expect.has("stop")) {
      assertEquals("stop $where", list("stop"), if (state.active) listOf(state.range.start, state.range.end) else null)
    }
    if (expect.has("hasPrevious")) assertEquals("hasPrevious $where", expect.getBoolean("hasPrevious"), state.hasPrevious)
    if (expect.has("nextIsLast")) assertEquals("nextIsLast $where", expect.getBoolean("nextIsLast"), state.nextIsLast)
    if (expect.has("stops")) {
      val stops = core.snippets.stops.map { s ->
        "${s.range.start} ${s.range.end}" + (if (s.current) " c" else "") + (if (s.copy) " =" else "") + (if (s.last) " 0" else "")
      }
      assertEquals("stops $where", list("stops"), stops)
    }
    if (expect.has("snippetMoved")) {
      assertEquals("snippetMoved $where", expect.getBoolean("snippetMoved"), state.version != snippetBefore)
    }
  }

  private fun checkCompletions(expect: JSONObject, where: String) {
    if (completionState == null) return
    // Ops that are not about the list, such as undo, leave the state to this sync.
    syncCompletions()
    val state = completionState!!
    val rows = core.completions.rows(0, state.count)
    fun list(key: String) = expect.optJSONArray(key)?.let { a -> (0 until a.length()).map { a.get(it) } }
    if (expect.has("list")) assertEquals("list $where", list("list"), if (state.open) rows.map { it.label } else null)
    if (expect.has("selected")) assertEquals("selected $where", expect.getInt("selected"), state.selected)
    if (expect.has("loading")) assertEquals("loading $where", expect.getBoolean("loading"), state.loading)
    if (expect.has("range")) assertEquals("range $where", list("range"), listOf(state.start, state.end))
    if (expect.has("byHand")) assertEquals("byHand $where", expect.getBoolean("byHand"), state.byHand)
    if (expect.has("strip")) assertEquals("strip $where", expect.getBoolean("strip"), state.strip)
    if (expect.has("details")) assertEquals("details $where", list("details"), rows.map { it.detail })
    if (expect.has("sources")) assertEquals("sources $where", list("sources"), rows.map { it.source.name.lowercase() })
    if (expect.has("kinds")) assertEquals("kinds $where", list("kinds"), rows.map { it.kind.name.lowercase() })
    if (expect.has("matched")) assertEquals("matched $where", list("matched"), rows.firstOrNull()?.matched)
    if (expect.has("indexes")) assertEquals("indexes $where", list("indexes"), rows.map { it.index })
    if (expect.has("moved")) assertEquals("moved $where", expect.getBoolean("moved"), state.version != versionBefore)
    if (expect.has("key")) assertEquals("key $where", expect.getString("key"), keyResult?.name?.lowercase())
    if (expect.has("asked")) {
      val e = expect.optJSONObject("asked")
      assertEquals("asked word $where", e?.opt("word"), asked?.word)
      assertEquals("asked start $where", e?.opt("start"), asked?.range?.start)
      assertEquals("asked end $where", e?.opt("end"), asked?.range?.end)
      assertEquals("asked reason $where", e?.opt("reason"), asked?.reason?.name?.lowercase())
      e?.opt("inside")?.let { assertEquals("asked inside $where", it, asked?.inside?.name?.lowercase()) }
      e?.opt("delay")?.let { assertEquals("asked delay $where", it, askedDelay) }
      e?.opt("line")?.let { assertEquals("asked line $where", it, asked?.position?.line) }
      e?.opt("column")?.let { assertEquals("asked column $where", it, asked?.position?.column) }
      e?.opt("revision")?.let { assertEquals("asked revision $where", it, asked?.revision) }
      e?.opt("language")?.let { assertEquals("asked language $where", it, asked?.languageId) }
    }
  }

  // (line, rows) or (line, rows, width) per measured line, with -1 for no width.
  private fun measuredLines(op: JSONObject): List<List<Int>> {
    val lines = op.optJSONArray("lines") ?: JSONArray()
    return (0 until lines.length()).map { i ->
      val line = lines.getJSONArray(i)
      listOf(line.getInt(0), line.getInt(1), line.optInt(2, -1))
    }
  }

  private fun checkLayout(expect: JSONObject, where: String) {
    val vp = viewport ?: return
    // Read first, since asking for the gaps outside a draw must leave the scroll read after it alone.
    if (expect.has("gaps")) {
      val gaps = expect.getJSONArray("gaps")
      val expected = (0 until gaps.length()).map { i -> gaps.getJSONArray(i).let { Viewport.Gap(it.getInt(0), it.getInt(1), it.getInt(2)) } }
      assertEquals("gaps $where", expected, vp.gaps())
    }
    fun pair(key: String) = expect.getJSONArray(key).let { listOf(it.getInt(0), it.getInt(1)) }
    fun keyed(key: String, actual: (Int) -> Any) {
      val o = expect.getJSONObject(key)
      val expected = o.keys().asSequence().associate { it.toInt() to o.get(it) }
      assertEquals("$key $where", expected, expected.mapValues { (k, _) -> actual(k) })
    }
    if (expect.has("widthChanged")) assertEquals("widthChanged $where", expect.getBoolean("widthChanged"), widthChanged)
    if (expect.has("scroll")) assertEquals("scroll $where", pair("scroll"), listOf(vp.scrollX, vp.scrollY))
    if (expect.has("maxScroll")) assertEquals("maxScroll $where", pair("maxScroll"), listOf(vp.maxScrollX, vp.maxScrollY))
    if (expect.has("content")) assertEquals("content $where", pair("content"), listOf(vp.contentWidth, vp.contentHeight))
    if (expect.has("visible")) assertEquals("visible $where", pair("visible"), listOf(vp.firstVisibleLine(), vp.lastVisibleLine()))
    if (expect.has("totalRows")) assertEquals("totalRows $where", expect.getInt("totalRows"), vp.totalRows)
    if (expect.has("rowStart")) keyed("rowStart") { vp.rowStart(it) }
    if (expect.has("lineAtRow")) keyed("lineAtRow") { vp.lineAtRow(it) }
    if (expect.has("isGapRow")) keyed("isGapRow") { vp.isGapRow(it) }
    if (expect.has("lineTop")) keyed("lineTop") { vp.lineTop(it) }
  }
}

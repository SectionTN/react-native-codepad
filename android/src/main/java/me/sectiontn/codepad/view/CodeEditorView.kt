package me.sectiontn.codepad.view

import android.content.Context
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.TextPaint
import android.util.Log
import android.util.TypedValue
import android.view.InputDevice
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewTreeObserver
import android.view.ViewConfiguration
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.widget.Magnifier
import me.sectiontn.codepad.core.Change
import me.sectiontn.codepad.core.ChangeOrigin
import me.sectiontn.codepad.core.CompletionConfig
import me.sectiontn.codepad.core.CompletionDisplay
import me.sectiontn.codepad.core.CompletionKey
import me.sectiontn.codepad.core.CompletionKeyResult
import me.sectiontn.codepad.core.CompletionRequest
import me.sectiontn.codepad.core.Decoration
import me.sectiontn.codepad.core.EditorCore
import me.sectiontn.codepad.core.EditorFrame
import me.sectiontn.codepad.core.EditorSettings
import me.sectiontn.codepad.core.FrameReader
import me.sectiontn.codepad.core.Range
import me.sectiontn.codepad.core.SearchQuery
import me.sectiontn.codepad.core.Selection
import me.sectiontn.codepad.core.SnippetState
import me.sectiontn.codepad.core.SnippetStop
import me.sectiontn.codepad.core.TextMovement
import me.sectiontn.codepad.core.moved
import me.sectiontn.codepad.input.ComposedText
import me.sectiontn.codepad.input.CoreCommands
import me.sectiontn.codepad.input.ImeSession
import me.sectiontn.codepad.input.KeyCommand
import me.sectiontn.codepad.input.KeyCommands
import me.sectiontn.codepad.input.SnippetKey
import me.sectiontn.codepad.layout.CaretMover
import me.sectiontn.codepad.layout.GutterMetrics
import me.sectiontn.codepad.layout.LayoutCache
import me.sectiontn.codepad.layout.LineGeometry
import me.sectiontn.codepad.layout.LineLayout
import me.sectiontn.codepad.layout.RowGeometry
import me.sectiontn.codepad.layout.RowMetrics
import me.sectiontn.codepad.layout.Viewport
import me.sectiontn.codepad.syntax.CoreNative
import me.sectiontn.codepad.syntax.Highlighter
import me.sectiontn.codepad.syntax.LanguageRegistry
import me.sectiontn.codepad.syntax.Snapshot
import me.sectiontn.codepad.syntax.SyntaxEngine
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs

/**
 * Draws the document through a viewport (height map, layout cache, gutter, active line, selection, caret,
 * handles) and handles touch: scrolling with flings, taps, double taps, long press word selection and
 * handle drags.
 */
class CodeEditorView(context: Context) : View(context) {
  // Replaced once when initialValue loads. The JS thread reads it, so the reference must be volatile.
  @Volatile
  var core: EditorCore = EditorCore()
    private set

  @Volatile
  var frame: FrameInfo = FrameInfo.EMPTY
    private set

  var typefaceResolver: ((String) -> Typeface?)? = null
  var onFirstDraw: (() -> Unit)? = null
  var onScrollListener: ((FrameInfo) -> Unit)? = null
  var onSelectionListener: ((Selection) -> Unit)? = null
  var onContentSizeListener: ((Float, Float) -> Unit)? = null
  var onGapLayoutListener: ((List<GapRect>) -> Unit)? = null
  var onCompletionsListener: ((CompletionList) -> Unit)? = null

  /** Where the user is in an accepted suggestion with placeholders, null once it is over. */
  var onSnippetListener: ((SnippetEvent?) -> Unit)? = null

  /** A request for the app's provider with the caret's line up to the caret. Null: nobody waits for the last one. */
  var onCompletionRequestListener: ((CompletionRequest?, String) -> Unit)? = null

  var isScrollEnabled = true
    private set

  var isReadOnly = false
    private set

  // revision is the snapshot the spans came from, -1 when the line was laid out plain.
  private class Entry(val layout: LineLayout, val spans: IntArray?, var revision: Int)

  private val density = resources.displayMetrics.density
  private val mainHandler = Handler(Looper.getMainLooper())
  private val paint = TextPaint(TEXT_FLAGS)
  private val gutterPaint = TextPaint(TEXT_FLAGS)
  private var theme: ThemeColors = ThemeColors.default
  private var lineHeight = 1.4f
  private var languageId: String? = null
  private var metrics: RowMetrics? = null
  private var snapshot: Snapshot? = null
  // The revision of the last snapshot prepare consumed; a snapshot based on it re-queries only the lines it changed.
  private var appliedRevision = -1
  private val kept = KeptSpans()
  private var highlighter: Highlighter? = null
  // Read by the instrumented tests, which hold its worker.
  var engine: SyntaxEngine? = null
    private set

  private val viewport = Viewport()
  private val cache = LayoutCache<Entry>(64)
  // The draw's (line, revision) pairs for the frame call and (line, rows, width) triples for the measure call, kept across draws.
  private var framePairs = IntArray(256)
  private var measuredLines = IntArray(96)
  private val frameReader = FrameReader()
  // The frame of the draw in progress: from the frame call to the end of publish, every read comes from it.
  private var drawFrame: EditorFrame? = null
  private val painter = EditorPainter(viewport, { cache[it]?.layout }, paint, gutterPaint, density)
  private val decorationPainter = DecorationPainter(density)
  private var goalX: Float? = null
  private var movingVertically = false
  private val geometry = object : LineGeometry {
    private fun entry(line: Int) = cache[line] ?: layoutLine(line)
    override fun rows(line: Int): Int = entry(line).layout.rowCount
    override fun rowOf(line: Int, column: Int): Int = entry(line).layout.rowOf(column)
    override fun caretX(line: Int, column: Int): Float = entry(line).layout.caretX(column)
    override fun columnAt(line: Int, row: Int, x: Float): Int = entry(line).layout.columnAt(row, x)
  }

  private val decorations = Decorations()
  private val snippetPainter = SnippetPainter(density)

  // Fills read the cache only, so a line without a layout ends the walk instead of building one.
  private val rowGeometry = object : RowGeometry {
    override val rowHeight: Int get() = rowMetrics().rowHeight
    override val spaceWidth: Float get() = rowMetrics().spaceWidth
    override val viewHeight: Int get() = height
    override val originX: Float get() = viewport.viewX(0f)
    override fun lineAt(offset: Int): Int = docLineAt(offset)
    override fun lineStart(line: Int): Int = docLineStart(line)
    override fun lineLength(line: Int): Int = docLineLength(line)
    override fun lineTop(line: Int): Int = viewport.lineTop(line)
    override fun rowCount(line: Int): Int = cache[line]?.layout?.rowCount ?: 0
    override fun rowSpans(line: Int, from: Int, to: Int, out: (row: Int, left: Float, right: Float) -> Unit) {
      cache[line]?.layout?.selectionRows(from, to, out)
    }
  }

  private var lineNumbers = true
  private var highlightActiveLine = true
  private var brackets = BracketHighlight(core)
  private var search: SearchController? = null
  private val completionHost = CompletionHost()
  private var completions = CompletionController(core, completionHost)
  private var completionConfig = CompletionConfig()
  private val snippet = SnippetController(SnippetSource()) { onSnippetListener }

  // The selection is a stop that the editor chose, which shows no handles until a finger touches the text.
  private var choseStop = false

  // The document's revision at the last change the view heard of.
  private var seenRevision = 0

  // Null while the editor draws no list.
  private var suggestionOverlay: SuggestionOverlay? = null
  private val composedText = ComposedText { bridge.converts() }

  // The keyboard app sends the key being dispatched, whatever device it names.
  private var keyFromKeyboard = false

  // The key the open list or a snippet took, until it comes up.
  private var takenKey = KeyEvent.KEYCODE_UNKNOWN
  private var watchingScroll = false
  private var listScrolled = false

  // The editor draws no frame while only the page around it scrolls.
  private val onPageScroll = ViewTreeObserver.OnScrollChangedListener {
    if (completions.open) {
      // It comes before the draw, and a letter just typed left its line without a layout until then.
      val line = docLineAt(core.selection.head)
      if (cache[line] == null) layoutLine(line)
      when {
        caretInView() -> Unit
        // The draw of this frame may bring the caret back, so it looks again.
        revealPending -> listScrolled = true
        else -> {
          completions.hide()
          completions.report()
        }
      }
    }
  }
  // No frame tells the app of an editor that cannot be seen.
  private val leaveList = Runnable {
    if (!isShown) {
      completions.hide()
      completions.report()
      snippet.report()
    }
  }
  private var placeholder: String? = null
  private var drawn = false

  private val viewConfig = ViewConfiguration.get(context)
  private val scroller = ScrollController(context, this)
  private val gestures = GestureMachine(
    GestureHost(),
    GestureMachine.Config(
      touchSlop = viewConfig.scaledTouchSlop.toFloat(),
      doubleTapSlop = viewConfig.scaledDoubleTapSlop.toFloat(),
      doubleTapTimeout = ViewConfiguration.getDoubleTapTimeout().toLong(),
      longPressTimeout = ViewConfiguration.getLongPressTimeout().toLong(),
    ),
  )
  private val longPressRunnable = Runnable { gestures.longPress() }
  private var velocity: VelocityTracker? = null
  private var touchX = 0f
  private var touchY = 0f
  private var scrollDirty = false
  private var wordAnchor = Range(0, 0)

  // A finger, a pen or a mouse button is down on the editor.
  private var pressed = false

  private val handles = SelectionHandles(context)
  private var magnifier: Magnifier? = null
  private var caretVisible = true
  private var selectionDirty = false
  private var dropped = false

  // True once release() freed the core of a dropped view, so its input connection stops calling it.
  internal var coreReleased = false
    private set
  private var contentDirty = false
  private var lastContentWidth = -1f
  private var lastContentHeight = -1f
  private var gapsDirty = false
  private var grabDy = 0f
  private var dragFixed = 0
  private var anchorX = 0f
  private var anchorY = 0f
  private val blink = object : Runnable {
    override fun run() {
      caretVisible = !caretVisible
      invalidate()
      // A flipped debug setting swaps the recording connection in or out without a tap.
      if (debugSwitch() != recording) restartInput()
      postDelayed(this, CARET_BLINK_MS)
    }
  }
  private val hideInsertion = Runnable {
    handles.insertionVisible = false
    invalidate()
  }
  private val clipboard = ClipboardActions(context)
  private val menu = EditMenu(this, MenuHost())

  var onFocusListener: ((Boolean) -> Unit)? = null
  var onChangeListener: ((Change, ChangeOrigin) -> Unit)? = null

  /** Once after each edit of the app, call of the keyboard or key, when all of its changes are in. */
  var onTextListener: (() -> Unit)? = null

  // Read on the JS thread by isFocused().
  @Volatile
  var focused = false
    private set

  var ime = ImeSession(core)
    private set

  var lastInputType = 0
    private set

  private val bridge = InputMethodBridge(this)
  private var suggestions = InputMethodBridge.Suggestions.Off
  private var autoFocusPending = false
  private var imeDirty = false
  private var anchorDirty = false
  private var cursorUpdateOnce = false
  private var revealPending = false
  // Keyboard avoidance: the tracker turns the window's IME overlap into a second bottom inset in px.
  private var avoidsKeyboard = false
  private var keyboardInset = 0
  private var keyboardTop = Int.MAX_VALUE
  private var keyboard = Keyboard()

  // What a strip that any letter can bring takes over the keyboard, so that a letter scrolls nothing.
  private var stripRoom = 0
  private val roomHold = RoomHold(object : RoomHold.Host {
    override fun post(delayMillis: Long, task: Runnable) {
      mainHandler.postDelayed(task, delayMillis)
    }

    override fun cancel(task: Runnable) = mainHandler.removeCallbacks(task)

    override fun released() = updateStripRoom()
  })
  private var watchingWindow = false

  // A window that makes room for the keyboard by itself keeps its insets, so only its layout tells of them.
  private val onWindowLayout = ViewTreeObserver.OnGlobalLayoutListener {
    keyboardTracker?.check()
    if (stripRoom > 0) updateKeyboardInset()
  }
  private val windowSpot = IntArray(2)
  private val rootMatrix = Matrix()
  // Page mode under avoidKeyboard: a reveal due before the next draw, the room at the last check, a reveal left short.
  private var pageRevealPending = false
  private var watchingPage = false
  private var pageRoomSeen: PageRoom? = null
  private var pageShort = false
  // The scroller, its offset and the scroll above it as the last page reveal left them: any scroll ends a short reveal.
  private var pageLeft: View? = null
  private var pageLeftY = 0
  private var pageLeftAbove = 0L
  private val onPageLayout = ViewTreeObserver.OnGlobalLayoutListener { pageChanged() }
  // Before the draw, so the page moves in the frame that shows the caret's new row.
  private val onPagePreDraw = ViewTreeObserver.OnPreDrawListener {
    if (revealPending || pageRevealPending) {
      pageRevealPending = false
      revealInPage()
    }
    true
  }
  private var keyboardOffset = 0
  private var keyboardTracker: KeyboardInsetTracker? = null
  private var contentInsetTop = 0f
  private var contentInsetBottom = 0f
  private var contentInsetLeft = 0f
  private var contentInsetRight = 0f
  private var inputTime = 0L
  private var inputWork = 0L
  private var drawStart = 0L
  private var debugOn = false
  private var debugChecked = 0L
  private var recording = false
  private var recorder: RecordingInputConnection? = null
  private var externalSelection = false

  init {
    isFocusable = true
    isFocusableInTouchMode = true
    // The caret shows focus. The system overlay would tint the whole editor after a mouse click or a hardware key.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) defaultFocusHighlightEnabled = false
    gutterPaint.textAlign = Paint.Align.RIGHT
    applyFont(Typeface.MONOSPACE, 14f)
    paint.color = theme.foreground
    scroller.setColor(theme.foreground)
    handles.setColor(theme.cursor)
    viewport.textPadding = dp(TEXT_PADDING_DP)
    wire(core)
  }

  fun setInitialText(value: String) {
    val settings = core.settings
    val old = core
    core = EditorCore(value).also { it.settings = settings }
    wire(core)
    val existing = engine
    if (existing != null) existing.attach(core) else engine()
    old.close()
    // The new document starts at revision 0 like the old one, so a kept snapshot would pass the revision check.
    snapshot?.let { engine?.release(it) ?: it.close() }
    snapshot = null
    configureCompletions()
    resetDocument()
    if (isFocused) restartInput()
  }

  fun setText(text: String, keepHistory: Boolean) {
    core.asOneEdit {
      ime.reset()
      core.setText(text, keepHistory)
    }
    completions.touch()
    scroller.abort()
    viewport.scrollTo(0, 0)
    restartInput()
    invalidate()
  }

  fun setLanguage(id: String?) {
    if (id == languageId) return
    languageId = id
    highlighter = id?.let { LanguageRegistry.resolve(it) }?.let { Highlighter(it) }
    engine().setLanguage(id)
    // The old grammar's tree would paint garbage under the new query until the next snapshot lands.
    snapshot?.close()
    snapshot = null
    completions.touch()
    kept.clear()
    cache.clear()
    invalidate()
  }

  fun setTheme(colors: ThemeColors) {
    theme = colors
    painter.theme = colors
    paint.color = colors.foreground
    scroller.setColor(colors.foreground)
    handles.setColor(colors.cursor)
    dropLayouts()
    invalidate()
  }

  fun setFont(family: String?, sizeDp: Float, lineHeightMultiplier: Float) {
    lineHeight = lineHeightMultiplier
    // React Native's font manager answers a name it does not know with the system default.
    val typeface = family?.let { typefaceResolver?.invoke(it) }?.takeUnless { it === Typeface.DEFAULT }
    val oldTypeface = paint.typeface
    val oldSize = paint.textSize
    applyFont(typeface ?: Typeface.MONOSPACE, sizeDp)
    // A line height alone changes no width and no wrapped row.
    val keepsSizes = paint.typeface == oldTypeface && paint.textSize == oldSize
    relayout(keepsSizes)
    val overlay = suggestionOverlay ?: return
    if (!keepsSizes) overlay.fontChanged()
    // The chips of a strip are as high as the font needs.
    updateStripRoom()
  }

  fun setLineNumbers(enabled: Boolean) {
    if (lineNumbers == enabled) return
    lineNumbers = enabled
    relayout()
  }

  fun setSoftWrap(enabled: Boolean) {
    if (viewport.wrap == enabled) return
    viewport.wrap = enabled
    relayout()
  }

  fun setHighlightActiveLine(enabled: Boolean) {
    highlightActiveLine = enabled
    invalidate()
  }

  fun setMatchBrackets(enabled: Boolean) {
    brackets.enabled = enabled
    invalidate()
  }

  fun setReadOnly(enabled: Boolean) {
    if (isReadOnly == enabled) return
    isReadOnly = enabled
    configureCompletions()
    if (!isFocused) return
    if (enabled) bridge.hideKeyboard()
    restartInput()
  }

  fun setSuggestions(mode: InputMethodBridge.Suggestions) {
    if (suggestions == mode) return
    suggestions = mode
    if (isFocused) restartInput()
  }

  fun setCompletions(config: CompletionConfig) {
    completionConfig = config
    configureCompletions()
  }

  private fun configureCompletions() {
    val enabled = completionConfig.enabled && !isReadOnly
    if (!enabled) endSnippet()
    drawList(enabled && completionConfig.display != CompletionDisplay.App)
    completions.configure(completionConfig.copy(enabled = enabled))
    watchScroll()
  }

  private fun drawList(on: Boolean) {
    if (on != (suggestionOverlay != null)) {
      suggestionOverlay?.stop()
      suggestionOverlay = if (on) SuggestionOverlay(this, completions, OverlayHost()) else null
      followKeyboard()
    }
    updateStripRoom()
    suggestionOverlay?.wake()
  }

  /** The list in the root of the window while the editor draws one. Read by the instrumented tests. */
  val suggestionList: View? get() = suggestionOverlay?.view

  /** The bar on the keyboard while a snippet goes on. Read by the instrumented tests. */
  val snippetBar: View? get() = suggestionOverlay?.snippetBar

  /** Opens the list at the caret. The editor takes the focus, since a list gets its keys there, but shows no keyboard. */
  fun showCompletions() {
    if (!completions.enabled) return
    checkKeyboard()
    focusKeepingPage()
    // A list at a caret that no row shows would have no place.
    revealPending = true
    invalidate()
    completions.show()
  }

  fun hideCompletions() = completions.hide()

  /** Highlights a row of the list the app was sent last, -1 for none. */
  fun selectCompletion(index: Int) = completions.select(index)

  /** Takes a row of the list the app was sent last, -1 for the highlighted one. False when nothing was accepted. */
  fun acceptCompletion(index: Int): Boolean = acceptItem { first -> completions.accept(index, first) }

  private fun acceptItem(accept: (first: () -> Unit) -> Boolean): Boolean {
    var accepted = false
    var composed = false
    inputWork(typed = false) {
      accepted = accept {
        composed = ime.composing != null
        ime.finishComposingText()
      }
      // A keyboard that still holds the word would send all of it again with the next letter.
      if (composed) restartInput()
    }
    if (!accepted) return false
    snippet.accepted()
    choseStop = true
    focusKeepingPage()
    suggestionOverlay?.wake()
    revealPending = true
    invalidate()
    return true
  }

  /** Selects the next stop of a snippet, or the one before, and takes the focus as Tab does. False without a snippet. */
  fun moveStop(forward: Boolean): Boolean {
    if (!snippet.active) return false
    menu.hide()
    var moved = false
    inputWork(typed = false) {
      val composed = ime.composing != null
      ime.finishComposingText()
      moved = core.snippets.move(forward)
      // A keyboard that still holds the word would send all of it again with the next letter.
      if (composed) restartInput()
    }
    snippet.touch()
    if (!moved) return false
    choseStop = true
    hideInsertionHandle()
    focusKeepingPage()
    revealPending = true
    invalidate()
    return true
  }

  // The text and the selection stay.
  private fun endSnippet() {
    if (!snippet.active) return
    ime.endStep()
    core.snippets.end()
    snippet.touch()
    suggestionOverlay?.wake()
    invalidate()
  }

  /** Runs what the app or a finger asks for, whose offsets go through `at`: copies that waited for the keyboard go in first. */
  private inline fun <T> fromOutside(block: (at: (Int) -> Int) -> T): T = core.asOneEdit {
    val copies = if (snippet.active) ime.endStep() else emptyList()
    block { copies.moved(it) }
  }

  fun setSelection(anchor: Int, head: Int) = fromOutside { at -> core.setSelection(at(anchor), at(head)) }

  fun insertText(text: String) = fromOutside { core.insertText(text) }

  fun replaceRange(start: Int, end: Int, text: String) {
    fromOutside { at -> core.replace(at(start), at(end), text) }
  }

  fun answerCompletions(id: Int, items: IntArray, text: String, incomplete: Boolean) =
    completions.answer(id, items, text, incomplete)

  fun setAutoFocus(enabled: Boolean) {
    autoFocusPending = enabled
    if (enabled && isAttachedToWindow) runAutoFocus()
  }

  fun setEditorSettings(settings: EditorSettings) {
    if (core.settings == settings) return
    val tabChanged = core.settings.tabSize != settings.tabSize
    core.settings = settings
    if (tabChanged) {
      metrics = null
      relayout()
    }
  }

  fun focus() {
    focusKeepingPage()
    showKeyboard()
  }

  fun blur() {
    bridge.hideKeyboard()
    clearFocus()
  }

  fun undo() {
    val done = core.asOneEdit {
      ime.reset()
      core.undo()
    }
    if (done) afterHistory()
  }

  fun redo() {
    ime.reset()
    if (core.redo()) afterHistory()
  }

  private fun afterHistory() {
    // A stop that comes back selected is the editor's choice again, and any other text the user's own.
    choseStop = core.selection.range == snippet.current.range
    restartInput()
    revealPending = true
    invalidate()
  }

  fun setPlaceholder(text: String?) {
    placeholder = text
    invalidate()
  }

  /** Insets in dp. The bottom inset is how consumers keep the caret above a toolbar. */
  fun setContentInsets(top: Float, bottom: Float, left: Float, right: Float) {
    contentInsetTop = top
    contentInsetBottom = bottom
    contentInsetLeft = left
    contentInsetRight = right
    applyInsets()
  }

  /** Space in dp between the text and the left and right edges of the text area. */
  fun setTextPadding(value: Float) {
    val px = dp(value.coerceAtLeast(0f))
    if (px == viewport.textPadding) return
    viewport.textPadding = px
    relayout()
    if (isFocused) revealPending = true
  }

  /** The keyboard's top in window pixels from KeyboardInsetTracker, Int.MAX_VALUE with none. Tests inject one here. */
  fun applyKeyboardTop(px: Int, seen: Keyboard = keyboard) {
    val before = keyboard
    val moved = px != keyboardTop
    keyboard = seen
    keyboardTop = px
    updateStripRoom()
    updateKeyboardInset()
    // The tracker repeats an unchanged top on every insets pass, which must not undo a scroll by hand.
    if (moved && avoidsKeyboard) pageChanged()
    if (seen != before) suggestionOverlay?.keyboardChanged(before)
  }

  private fun updateStripRoom() {
    if (roomHold.holds) return
    val room = if (isFocused && avoidsKeyboard) suggestionOverlay?.room() ?: 0 else 0
    if (room == stripRoom) return
    stripRoom = room
    updateKeyboardInset()
    pageChanged()
  }

  // The lowest window y for the caret's row in both modes, over the keyboard, keyboardOffset and the strip.
  private fun caretLimit(): Int {
    val floor = if (stripRoom == 0) 0 else rootView.height - maxOf(keyboard.now, windowBars().bottom)
    return KeyboardInset.caretLimit(keyboardTop, keyboardOffset, stripRoom, floor)
  }

  // A scrolling editor takes its overlap with what the caret has to stay over as a bottom inset.
  private fun updateKeyboardInset() {
    var inset = 0
    if (isScrollEnabled && avoidsKeyboard) {
      getLocationInWindow(windowSpot)
      val end = windowSpot[1] + height
      val seen = rootView.height - keyboard.now
      // adjustPan brings the end of an editor that fits onto the keyboard. It leaves a taller one where it is.
      val panned = keyboard.pans && height <= seen - windowBars().top
      inset = KeyboardInset.overlap(if (panned) minOf(end, seen) else end, caretLimit())
    }
    if (inset == keyboardInset) return
    keyboardInset = inset
    applyInsets()
  }

  /**
   * Page mode under avoidKeyboard: scrolls the nearest vertical scroller the least that shows the caret row inside it
   * and above the keyboard's top raised by keyboardOffset.
   */
  private fun revealInPage() {
    if (isScrollEnabled || !avoidsKeyboard || !isFocused) return
    // No scroller has room yet, so the next resize tries again.
    val page = pageScroller() ?: run {
      pageShort = true
      pageLeft = null
      return
    }
    // From the layout, as revealCaret reads it, so a reveal before the draw sees the caret's new row.
    val m = rowMetrics()
    val head = core.selection.head
    val line = core.document.lineAt(head)
    val entry = cache[line] ?: layoutLine(line)
    getLocationInWindow(windowSpot)
    val rowTop = windowSpot[1] + viewport.lineTop(line) + entry.layout.rowOf(head - core.document.lineStart(line)) * m.rowHeight
    page.getLocationInWindow(windowSpot)
    val limit = caretLimit()
    // The scroller clamps its own scrollBy, so a direction it can move in is open-ended here.
    val delta = CoreNative.pageRevealDelta(
      rowTop, rowTop + m.rowHeight, windowSpot[1], windowSpot[1] + page.height, limit, 0,
      if (page.canScrollVertically(-1)) Int.MAX_VALUE else 0, if (page.canScrollVertically(1)) Int.MAX_VALUE else 0,
    )
    val wanted = CoreNative.pageRevealDelta(
      rowTop, rowTop + m.rowHeight, windowSpot[1], windowSpot[1] + page.height, limit, 0, Int.MAX_VALUE, Int.MAX_VALUE,
    )
    val before = page.scrollY
    if (delta != 0) page.scrollBy(0, delta)
    pageShort = page.scrollY - before != wanted
    pageLeft = page
    pageLeftY = page.scrollY
    pageLeftAbove = scrollAbove(page)
  }

  // The scroll of every parent above view, which moves it without a layout.
  private fun scrollAbove(view: View): Long {
    var above = 0L
    var p = view.parent as? View
    while (p != null) {
      above += p.scrollY
      p = p.parent as? View
    }
    return above
  }

  // The rect a ScrollView keeps in view for its focused child on focus and resize: in page mode, the caret's row.
  override fun getDrawingRect(outRect: Rect) {
    super.getDrawingRect(outRect)
    if (!isFocused || isScrollEnabled || !avoidsKeyboard || width == 0) return
    val head = core.selection.head
    val line = core.document.lineAt(head)
    val entry = cache[line] ?: layoutLine(line)
    val top = viewport.lineTop(line) + entry.layout.rowOf(head - core.document.lineStart(line)) * rowMetrics().rowHeight
    outRect.top = scrollY + top
    outRect.bottom = outRect.top + rowMetrics().rowHeight
    // Clipped to every scroller above by hand (React Native views don't clip children), so a resize never scrolls the rest in.
    getLocationInWindow(windowSpot)
    val shift = windowSpot[1] - scrollY
    var shownTop = outRect.top + shift
    var shownBottom = outRect.bottom + shift
    var p = parent as? View
    while (p != null) {
      if (p.canScrollVertically(1) || p.canScrollVertically(-1)) {
        p.getLocationInWindow(windowSpot)
        shownTop = maxOf(shownTop, windowSpot[1])
        shownBottom = minOf(shownBottom, windowSpot[1] + p.height)
      }
      p = p.parent as? View
    }
    if (shownTop < shownBottom) {
      outRect.top = shownTop - shift
      outRect.bottom = shownBottom - shift
    }
  }

  // The page scroller's band as laid out (scroll above added back) and the keyboard's limit, null with no scroller.
  private fun pageRoomNow(): PageRoom? {
    val page = pageScroller() ?: return null
    page.getLocationInWindow(windowSpot)
    val above = scrollAbove(page)
    val top = windowSpot[1] + above
    val limit = caretLimit()
    return PageRoom(page, top, top + page.height, if (limit == Int.MAX_VALUE) Long.MAX_VALUE / 4 else limit.toLong(), above)
  }

  // Less room than the last check, both at the current scroll, reveals: scrolling never does, more room only retries.
  private fun pageChanged() {
    val now = pageRoomNow()
    val seen = pageRoomSeen
    pageRoomSeen = now
    // A new scroller is compared by the room each one gave when it was read.
    val shrank = seen != null &&
      (now == null || now.at(now.above) < seen.at(if (now.scroller === seen.scroller) now.above else seen.above))
    if (shrank || pageStillShort()) revealInPage()
  }

  // A short reveal tries again only while the page and everything above it sit where the reveal left them.
  private fun pageStillShort(): Boolean {
    val left = pageLeft
    if (pageShort && left != null && (pageScroller() !== left || left.scrollY != pageLeftY || scrollAbove(left) != pageLeftAbove)) {
      pageShort = false
    }
    return pageShort
  }

  // The nearest parent that scrolls vertically: a horizontal scroller in between is skipped.
  private fun pageScroller(): View? {
    var p = parent as? View
    while (p != null && !(p.canScrollVertically(1) || p.canScrollVertically(-1))) p = p.parent as? View
    return p
  }

  // While a page-mode editor under avoidKeyboard has the focus, the scroller changing height (an avoiding view
  // shrinking it) shows the caret again.
  private fun watchPage() {
    val on = isFocused && isAttachedToWindow && !isScrollEnabled && avoidsKeyboard
    if (on == watchingPage) return
    watchingPage = on
    val observer = viewTreeObserver
    if (on) {
      pageRoomSeen = pageRoomNow()
      observer.addOnGlobalLayoutListener(onPageLayout)
      observer.addOnPreDrawListener(onPagePreDraw)
    } else {
      pageRevealPending = false
      pageShort = false
      pageLeft = null
      pageRoomSeen = null
      observer.removeOnGlobalLayoutListener(onPageLayout)
      observer.removeOnPreDrawListener(onPagePreDraw)
    }
  }

  // A ScrollView scrolls a focused child's whole rect into view before onFocusChanged, which moves the page under a
  // tall page-mode editor before the keyboard opens. The page reveal shows the caret instead.
  private fun focusKeepingPage() {
    val page = if (isFocused || isScrollEnabled || !avoidsKeyboard) null else pageScroller()
    val y = page?.scrollY ?: 0
    requestFocus()
    if (page != null && page.scrollY != y) page.scrollTo(page.scrollX, y)
  }

  /** Follows the window's IME insets while attached; off by default. */
  fun setAvoidKeyboard(on: Boolean) {
    avoidsKeyboard = on
    followKeyboard()
    updateStripRoom()
    updateKeyboardInset()
    watchPage()
  }

  val isAvoidingKeyboard: Boolean get() = avoidsKeyboard && keyboardTracker != null

  /** While the keyboard is up, its top counts this much higher, for a toolbar riding the keyboard. */
  fun setKeyboardOffset(value: Float) {
    val px = dp(value.coerceAtLeast(0f))
    if (px == keyboardOffset) return
    keyboardOffset = px
    updateKeyboardInset()
    pageChanged()
    suggestionOverlay?.wake()
  }

  private fun applyInsets() {
    when {
      viewport.setInsets(dp(contentInsetTop), dp(contentInsetBottom) + keyboardInset, dp(contentInsetLeft), dp(contentInsetRight)) -> relayout()
      viewport.clamp() -> onScrolled()
      else -> invalidate()
    }
    if (isFocused) revealPending = true
  }

  // A drawn list stands on the keyboard, also in an editor that does not avoid it.
  private fun followKeyboard() {
    if (isAttachedToWindow && (avoidsKeyboard || suggestionOverlay != null)) startKeyboardTracker() else stopKeyboardTracker()
    val on = isAttachedToWindow && suggestionOverlay != null
    if (on != watchingWindow) watchWindow(on)
  }

  private fun watchWindow(on: Boolean) {
    watchingWindow = on
    if (on) viewTreeObserver.addOnGlobalLayoutListener(onWindowLayout) else viewTreeObserver.removeOnGlobalLayoutListener(onWindowLayout)
  }

  // Before a list can open, which is a strip or a popup by the keyboard there is.
  private fun checkKeyboard() {
    if (suggestionOverlay != null) keyboardTracker?.check()
  }

  private fun startKeyboardTracker() {
    if (keyboardTracker != null) return
    keyboardTracker = KeyboardInsetTracker(this, ::applyKeyboardTop).also { it.start() }
  }

  private fun stopKeyboardTracker() {
    keyboardTracker?.stop()
    keyboardTracker = null
  }

  fun setScrollEnabled(enabled: Boolean) {
    if (enabled == isScrollEnabled) return
    isScrollEnabled = enabled
    scroller.abort()
    updateKeyboardInset()
    watchPage()
    if (watchingPage) {
      pageRevealPending = true
      invalidate()
    }
  }

  fun scrollToLine(line: Int, animated: Boolean) {
    scroller.abort()
    val s = viewport.scroll()
    if (animated) {
      scroller.animateTo(s.y) { lineTop(line).coerceAtMost(viewport.maxScrollY) }
    } else if (viewport.scrollTo(s.x, lineTop(line))) {
      onScrolled()
    }
  }

  private fun lineTop(line: Int): Int = viewport.rowStart(line.coerceIn(0, core.document.lineCount - 1)) * viewport.rowHeight

  /** Scrolls to the caret when it is out of view, to the line start too when both fit. The page follows in page mode. */
  fun revealSelection() {
    revealCaret()
    if (watchingPage) {
      pageRevealPending = true
      invalidate()
    }
  }

  private fun revealCaret() {
    val m = rowMetrics()
    val head = core.selection.head
    val line = core.document.lineAt(head)
    val entry = cache[line] ?: layoutLine(line)
    val col = head - core.document.lineStart(line)
    val row = entry.layout.rowOf(col)
    val x = Math.round(entry.layout.caretX(col))
    val top = (viewport.rowStart(line) + row) * m.rowHeight
    scroller.abort()
    if (viewport.reveal(x, top, x + dp(EditorPainter.CARET_WIDTH_DP), top + m.rowHeight)) onScrolled()
  }

  /** Document offset under a view point. Points left of the text snap to the row start, points below to the end. */
  fun offsetAt(x: Float, y: Float): Int {
    val doc = core.document
    val row = viewport.rowAt(y.toInt())
    if (row < 0) return 0
    if (row >= viewport.totalRows) return doc.length
    val line = viewport.lineAtRow(row)
    val entry = cache[line] ?: layoutLine(line)
    val rowInLine = (row - viewport.rowStart(line)).coerceIn(0, entry.layout.rowCount - 1)
    return doc.lineStart(line) + entry.layout.columnAt(rowInLine, viewport.contentX(x))
  }

  fun copy(): Boolean = clipboard.copy(core)

  fun cut(origin: ChangeOrigin = ChangeOrigin.Input) {
    if (!isReadOnly) fromOutside { clipboard.cut(core, origin) }
  }

  fun paste(origin: ChangeOrigin = ChangeOrigin.Input) {
    if (!isReadOnly && fromOutside { clipboard.paste(core, origin) }) revealSelection()
  }

  fun selectAll() {
    core.selectAll()
    menu.invalidateContentRect()
  }

  /** Throws IllegalArgumentException for an invalid regex. The matches arrive through whenSearchFresh. */
  fun setSearch(query: SearchQuery) = search().setQuery(query)

  fun clearSearch(): Unit = search?.setQuery(null) ?: Unit

  fun whenSearchFresh(block: () -> Unit) = search?.whenFresh(block) ?: block()

  val matchCount: Int get() = core.matchCount
  val matchLimited: Boolean get() = core.matchLimited

  fun findNext(): EditorCore.SearchHit? = fromOutside { core.findNext() }.also { afterSearchMove() }

  fun findPrevious(): EditorCore.SearchHit? = fromOutside { core.findPrevious() }.also { afterSearchMove() }

  fun replaceCurrent(text: String): Boolean = fromOutside { core.replaceCurrent(text) }.also { afterSearchMove() }

  fun replaceAll(text: String): Int = fromOutside { core.replaceAll(text) }.also { afterSearchMove() }

  private fun afterSearchMove() {
    revealSelection()
    invalidate()
  }

  private fun applyFont(typeface: Typeface, sizeDp: Float) {
    val size = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, sizeDp, resources.displayMetrics)
    paint.typeface = typeface
    paint.textSize = size
    gutterPaint.typeface = typeface
    gutterPaint.textSize = size
    metrics = null
  }

  private fun wire(core: EditorCore) {
    core.onChange = { change, origin -> onDocumentChange(change, origin) }
    core.onSelectionChange = { onSelectionMoved(it) }
    core.onTextChange = { onTextListener?.invoke() }
    viewport.attach(core)
    snippet.reset()
    seenRevision = 0
    ime = ImeSession(core) { snippet.active }
    brackets = BracketHighlight(core).also { it.enabled = brackets.enabled }
    search?.close()
    search = null
    suggestionOverlay?.stop()
    suggestionOverlay = null
    completions.close()
    completions = CompletionController(core, completionHost)
  }

  private fun search(): SearchController = search ?: SearchController(core, { post(it) }).also { controller ->
    controller.onResult = { count, ms ->
      if (debugSwitch()) Log.i(DebugSwitch.TAG, "{\"call\":\"search\",\"count\":$count,\"ms\":$ms}")
      invalidate()
    }
    search = controller
  }

  private fun onSelectionMoved(selection: Selection) {
    completions.touch()
    snippet.touch()
    // An edit that keeps text selected, such as a bracket around it, can tell of the selection before or after its change.
    if (choseStop && (selection.isEmpty || !(core.textChanged || core.document.revision != seenRevision))) choseStop = false
    if (!movingVertically) goalX = null
    selectionDirty = true
    if (!ime.applying) externalSelection = true
    imeDirty = true
    anchorDirty = true
    restartBlink()
  }

  private fun onDocumentChange(change: Change, origin: ChangeOrigin) {
    completions.touch()
    snippet.touch()
    seenRevision = change.revision
    val doc = core.document
    val first = doc.lineAt(change.start)
    // The core already moved the rows and gaps and clamped the scroll.
    kept.edited(first, change.start - doc.lineStart(first), change) { cache[it]?.spans }
    cache.shift(first, lineSpan(change.removed), lineSpan(change.inserted))
    if (pressed) {
      // A drag goes on from where its start is now.
      wordAnchor = Range(change.moved(wordAnchor.start), change.moved(wordAnchor.end))
      dragFixed = change.moved(dragFixed)
    }
    search?.onChange(change)
    if (updateGutter()) relayout()
    // A clamp the edit made reaches the scroll listener like any other move.
    if (viewport.scrollX / density != frame.scrollX || viewport.scrollY / density != frame.scrollY) onScrolled()
    hideInsertionHandle()
    menu.hide()
    restartBlink()
    imeDirty = true
    anchorDirty = true
    if (origin != ChangeOrigin.Api) revealPending = true
    if (!ime.applying && ime.onExternalChange(change)) restartInput()
    invalidate()
    onChangeListener?.invoke(change, origin)
  }

  private fun lineSpan(text: String): Int {
    var n = 1
    for (c in text) if (c == '\n') n++
    return n
  }

  /** Replaces the decorations. [revision] is the one they were computed for, below zero for the current text. */
  fun setDecorations(items: List<Decoration>, revision: Int) {
    // The core moves the gaps and keeps the top visible line in place.
    if (!core.setDecorations(items, revision)) return
    invalidate()
  }

  private fun resetDocument() {
    kept.clear()
    cache.clear()
    updateGutter()
    scroller.abort()
    viewport.scrollTo(0, 0)
    invalidate()
  }

  /** Width, wrap, font, gutter or inset changes drop every layout and keep the top visible line in place. */
  private fun relayout(keepsSizes: Boolean = false) {
    anchorDirty = true
    val anchor = viewport.anchor()
    viewport.rowHeight = rowMetrics().rowHeight
    dropLayouts()
    if (!keepsSizes) viewport.resetRows()
    updateGutter()
    viewport.restore(anchor)
    // The visible lines take their rows again right away, so the scroll range is right before the draw.
    layoutVisibleLines()
    invalidate()
  }

  // The lines keep their colors, since a parse can be under way when they are laid out again.
  private fun dropLayouts() {
    cache.forEachEntry { line, entry -> entry.spans?.let { kept.keep(line, it) } }
    cache.clear()
  }

  private fun layoutVisibleLines() {
    var line = viewport.firstVisibleLine()
    while (line < core.document.lineCount && line <= viewport.lastVisibleLine()) {
      if (cache[line] == null) layoutLine(line)
      line++
    }
  }

  private fun updateGutter(): Boolean {
    val w = if (lineNumbers) {
      GutterMetrics.width(core.document.lineCount, paint.measureText("0"), dp(EditorPainter.GUTTER_PADDING_DP).toFloat())
    } else {
      0
    }
    if (w == viewport.gutterWidth) return false
    viewport.gutterWidth = w
    return true
  }

  // Created on first use and after every re-attach, since detaching closes the parse thread.
  private fun engine(): SyntaxEngine = engine ?: SyntaxEngine(
    postToMain = { mainHandler.post(it) },
    onSnapshot = { onSnapshot(it) },
  ).also {
    engine = it
    it.setLanguage(languageId)
    it.attach(core)
  }

  private fun onSnapshot(next: Snapshot) {
    // A parse that started before a language switch still reports the old grammar; it must not paint.
    if (next.languageId != languageId) {
      engine?.release(next) ?: next.close()
      return
    }
    snapshot?.let { engine?.release(it) ?: it.close() }
    snapshot = next
    if (debugSwitch()) {
      val s = next.stats
      Log.i(DebugSwitch.TAG, "{\"call\":\"parse\",\"ms\":${s.latencyMillis},\"fresh\":${s.freshInjections},\"reused\":${s.reusedInjections},\"carried\":${s.carriedInjections}}")
    }
    completions.afterSnapshot()
    invalidate()
  }

  private fun rowMetrics(): RowMetrics = metrics ?: RowMetrics(paint, lineHeight, core.settings.tabSize).also {
    metrics = it
    viewport.rowHeight = it.rowHeight
  }

  private fun dp(value: Float): Int = Math.round(value * density)

  // Line reads for the geometry: from the frame while a draw runs, else one core call. Neither goes through the
  // document's checked members.
  private fun docLineAt(offset: Int): Int = drawFrame?.lineAt(offset) ?: CoreNative.docLineAt(core.document.handle, offset)

  private fun docLineStart(line: Int): Int = drawFrame?.lineStart(line) ?: CoreNative.docLineStart(core.document.handle, line)

  private fun docLineLength(line: Int): Int = drawFrame?.lineLength(line) ?: core.document.handle.let { h ->
    CoreNative.docLineEnd(h, line) - CoreNative.docLineStart(h, line)
  }

  /** Lays out one line plain, for hit tests and reveals on lines outside the drawn range. */
  private fun layoutLine(line: Int): Entry {
    val frame = drawFrame
    val spans = kept[line]
    val text = frame?.text(line) ?: core.document.lineOutsideFrame(line)
    val layout = LineLayout(text, spans, paint, theme, viewport.wrapWidth, core.settings.tabSize, rowMetrics())
    val entry = Entry(layout, spans, -1)
    cache.put(line, entry)
    viewport.measured(line, layout.rowCount, lineWidth(layout))
    return entry
  }

  /** The width of a line for the viewport, or -1 while wrapping. */
  private fun lineWidth(layout: LineLayout): Int = if (viewport.wrap) -1 else Math.round(layout.width())

  private fun onScrolled() {
    anchorDirty = true
    hideInsertionHandle()
    menu.invalidateContentRect()
    scrollDirty = true
    invalidate()
  }

  private fun scrollByTouch(dx: Float, dy: Float) {
    val rx = Math.round(dx)
    val ry = Math.round(dy)
    val moved = viewport.scrollBy(rx, ry)
    val s = viewport.lastScroll
    val overX = if (s.maxX > 0) rx - s.dx else 0
    val overY = if (s.maxY > 0) ry - s.dy else 0
    if (overX != 0 || overY != 0) scroller.pull(overX.toFloat(), overY.toFloat(), touchX, touchY, width, height)
    if (moved) onScrolled()
  }

  private fun fling(velocityX: Float, velocityY: Float) {
    val min = viewConfig.scaledMinimumFlingVelocity
    val s = viewport.scroll()
    val vx = if (abs(velocityX) > min && s.maxX > 0) -velocityX.toInt() else 0
    val vy = if (abs(velocityY) > min && s.maxY > 0) -velocityY.toInt() else 0
    if (vx == 0 && vy == 0) return
    scroller.fling(s.x, s.y, vx, vy, s.maxX, s.maxY)
  }

  /** Shows the caret at once and restarts the blink cycle. Runs on focus, edits and caret moves. */
  private fun restartBlink() {
    removeCallbacks(blink)
    caretVisible = true
    if (isFocused && isAttachedToWindow) postDelayed(blink, CARET_BLINK_MS)
    invalidate()
  }

  private fun showInsertionHandle() {
    handles.insertionVisible = true
    removeCallbacks(hideInsertion)
    postDelayed(hideInsertion, INSERTION_HANDLE_MS)
    invalidate()
  }

  private fun hideInsertionHandle() {
    removeCallbacks(hideInsertion)
    if (handles.insertionVisible) {
      handles.insertionVisible = false
      invalidate()
    }
  }

  /** View coordinates of the bottom of the caret row at [offset]. False when that line is not laid out. */
  private fun anchorAt(offset: Int, m: RowMetrics): Boolean {
    val line = docLineAt(offset)
    val entry = cache[line] ?: return false
    anchorTo(line, offset, entry, m)
    return true
  }

  private fun anchorTo(line: Int, offset: Int, entry: Entry, m: RowMetrics) {
    val col = offset - docLineStart(line)
    val row = entry.layout.rowOf(col)
    anchorX = viewport.viewX(entry.layout.caretX(col))
    anchorY = (viewport.lineTop(line) + (row + 1) * m.rowHeight).toFloat()
  }

  private fun placeHandles(m: RowMetrics) {
    val sel = core.selection
    handles.selectionVisible = !sel.isEmpty && !choseStop
    if (sel.isEmpty) {
      handles.hideStart()
      handles.hideEnd()
      if (anchorAt(sel.head, m)) handles.placeInsertion(anchorX, anchorY) else handles.hideInsertion()
    } else {
      handles.hideInsertion()
      if (anchorAt(sel.min, m)) handles.placeStart(anchorX, anchorY) else handles.hideStart()
      if (anchorAt(sel.max, m)) handles.placeEnd(anchorX, anchorY) else handles.hideEnd()
    }
  }

  private fun showMagnifier(x: Float, y: Float) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return
    val m = magnifier ?: Magnifier(this).also { magnifier = it }
    m.show(x, y)
  }

  private fun dismissMagnifier() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) magnifier?.dismiss()
  }

  internal fun onImeBatchEnded() {
    completions.flush()
    invalidate()
  }

  internal fun requestCursorUpdates(mode: Int) {
    if (bridge.requestCursorUpdates(mode)) {
      cursorUpdateOnce = true
      invalidate()
    }
  }

  internal fun insertNewlineFromIme(): Boolean {
    if (isReadOnly) return false
    ime.finishComposingText()
    core.insertNewline()
    return true
  }

  /** Remembers when input arrived so the next draw can log its latency, while the debug setting is on. */
  internal fun markInputTime(time: Long = SystemClock.uptimeMillis()) {
    if (inputTime == 0L && debugSwitch()) inputTime = time
  }

  /** A call of the keyboard app. [typed]: it puts in what the user types. */
  internal fun <T> keyboardWork(typed: Boolean, block: () -> T): T {
    if (typed) completions.fromKeyboardApp()
    val result = inputWork(typed, block)
    if (ime.lost) restartInput()
    return result
  }

  internal fun dispatchKeyFromKeyboard(event: KeyEvent): Boolean {
    keyFromKeyboard = true
    try {
      return ime.key { dispatchKeyEvent(event) }
    } finally {
      keyFromKeyboard = false
    }
  }

  /** Runs a key handler or keyboard call, syncs the suggestion list after it and adds its time to the next paint line. */
  internal fun <T> inputWork(typed: Boolean = true, block: () -> T): T {
    roomHold.typed()
    checkKeyboard()
    val started = SystemClock.uptimeMillis()
    val list = completions
    list.beginInput()
    try {
      return core.asOneEdit(block)
    } finally {
      list.endInput(typed)
      if (inputTime != 0L) inputWork += SystemClock.uptimeMillis() - started
    }
  }

  /** The document as the recorder logs it after each keyboard call. */
  internal fun imeState(): JSONObject {
    val sel = core.selection
    val comp = ime.composing
    val state = JSONObject()
      .put("sel", JSONArray().put(sel.anchor).put(sel.head))
      .put("comp", if (comp == null) JSONObject.NULL else JSONArray().put(comp.start).put(comp.end))
      .put("len", core.document.length)
    if (core.document.length <= RECORD_TEXT_LIMIT) state.put("text", core.document.text())
    return state
  }

  // Re-read at most once a second, so the setting can be flipped while the editor stays focused.
  private fun debugSwitch(): Boolean {
    val now = SystemClock.uptimeMillis()
    if (now - debugChecked > 1000) {
      debugChecked = now
      debugOn = DebugSwitch.isOn(context)
    }
    return debugOn
  }

  private fun restartInput() {
    ime.reset()
    if (isFocused) bridge.restartInput()
  }

  private fun showKeyboard() {
    if (!isReadOnly && isFocused) bridge.showKeyboard()
  }

  private fun runAutoFocus() {
    autoFocusPending = false
    post { focus() }
  }

  private fun flushIme(m: RowMetrics) {
    if (imeDirty && ime.batchDepth == 0) {
      imeDirty = false
      // Taps and hardware keys move the caret without a keyboard call; a replay needs that line.
      if (externalSelection) {
        externalSelection = false
        recorder?.logSelection(core.selection)
      }
      if (isFocused) bridge.updateSelection(core.selection, ime.composing)
      ime.told()
    }
    // It tells where the selection is, which the keyboard has to hear at the end of its batch and not in it.
    if (ime.batchDepth == 0 && (cursorUpdateOnce || (anchorDirty && bridge.monitorsCursor))) {
      cursorUpdateOnce = false
      anchorDirty = false
      if (isFocused) sendCursorAnchorInfo(m)
    }
    if (inputTime != 0L) {
      Log.i(DebugSwitch.TAG, "{\"call\":\"paint\",\"latency\":${SystemClock.uptimeMillis() - inputTime},\"work\":${inputWork + SystemClock.uptimeMillis() - drawStart}}")
      inputWork = 0L
      inputTime = 0L
    }
  }

  private fun sendCursorAnchorInfo(m: RowMetrics) {
    val doc = core.document
    val sel = core.selection
    val caret = caretRect(m, doc.lineAt(sel.head))
    val baseline = caret?.let { it.top - m.ascent } ?: 0f
    val range = ime.composing
    val bounds = ArrayList<RectF>()
    var text: String? = null
    if (range != null) {
      val line = doc.lineAt(range.start)
      val entry = cache[line]
      if (entry != null && doc.lineAt(range.end) == line) {
        text = doc.text(range.start, range.end)
        val ls = doc.lineStart(line)
        val lineTop = viewport.lineTop(line)
        for (i in range.start until range.end) {
          val col = i - ls
          val top = (lineTop + entry.layout.rowOf(col) * m.rowHeight).toFloat()
          val left = viewport.viewX(entry.layout.caretX(col))
          val right = viewport.viewX(entry.layout.caretX(col + 1))
          bounds.add(RectF(minOf(left, right), top, maxOf(left, right), top + m.rowHeight))
        }
      }
    }
    bridge.sendCursorAnchorInfo(sel, caret, baseline, range?.start ?: -1, text, bounds)
  }

  /** Bounds of the selection ends, or the caret, for anchoring the floating menu. Ends off screen keep their real position so the toolbar hides with them. */
  private fun selectionRect(out: Rect) {
    val m = rowMetrics()
    val sel = core.selection
    endRect(sel.min, m, out)
    if (!sel.isEmpty) {
      val end = Rect()
      endRect(sel.max, m, end)
      out.union(end)
    }
  }

  private fun endRect(offset: Int, m: RowMetrics, out: Rect) {
    val line = core.document.lineAt(offset)
    anchorTo(line, offset, cache[line] ?: layoutLine(line), m)
    out.set(anchorX.toInt(), (anchorY - m.rowHeight).toInt(), anchorX.toInt() + 1, anchorY.toInt())
  }

  private inner class CompletionHost : CompletionController.Host {
    override val snapshot: Long get() = this@CodeEditorView.snapshot?.pointer ?: 0L

    override val batching: Boolean get() = ime.batchDepth > 0

    override val listener: ((CompletionList) -> Unit)? get() = onCompletionsListener

    override fun suspended(): Boolean = composedText.suspends(ime.composing?.let { core.document.text(it.start, it.end) })

    // Not View.postDelayed, which holds the task of a detached view until it is attached again.
    override fun post(delayMillis: Long, task: Runnable) {
      mainHandler.postDelayed(task, delayMillis)
    }

    override fun cancel(task: Runnable) = mainHandler.removeCallbacks(task)

    override fun request(request: CompletionRequest, textBefore: String) {
      onCompletionRequestListener?.invoke(request, textBefore)
    }

    override fun dropRequest() {
      onCompletionRequestListener?.invoke(null, "")
    }

    override fun strip(): Boolean = suggestionOverlay?.stripStands ?: false

    override fun placeAt(offset: Int): CompletionPlace? {
      val line = docLineAt(offset)
      val rect = painter.caretRect(rowMetrics(), line, offset - docLineStart(line)) ?: return null
      return CompletionPlace(rect.left / density, rect.top / density, rect.width() / density, rect.height() / density)
    }

    override fun changed() {
      invalidate()
      suggestionOverlay?.wake()
    }
  }

  private inner class SnippetSource : SnippetController.Source {
    override val state: SnippetState get() = core.snippets.state

    override val stops: List<SnippetStop> get() = core.snippets.stops
  }

  private inner class OverlayHost : SuggestionOverlay.Host {
    override val config: CompletionConfig get() = completionConfig

    override val colors: PopupColors? get() = theme.popup

    override val typeface: Typeface get() = paint.typeface

    override val fontSize: Float get() = paint.textSize / density

    override val keyboard: Keyboard get() = this@CodeEditorView.keyboard

    override val keyboardOffset: Int get() = this@CodeEditorView.keyboardOffset

    override val snippet: SnippetState get() = this@CodeEditorView.snippet.current

    override fun settle(): Boolean {
      completions.flush()
      if (!completions.settled) return false
      if (!completions.open) return true
      // A fling moves its view inside the draw, so it takes its step now. The draw finds it at the same place.
      var p: View? = this@CodeEditorView
      while (p != null) {
        if (p === this@CodeEditorView || p.canScrollVertically(1) || p.canScrollVertically(-1) || p.canScrollHorizontally(1) || p.canScrollHorizontally(-1)) {
          p.computeScroll()
        }
        p = p.parent as? View
      }
      if (watchingPage && (revealPending || pageRevealPending)) {
        pageRevealPending = false
        revealInPage()
      }
      if (revealPending) {
        revealPending = false
        revealCaret()
      }
      layoutVisibleLines()
      return true
    }

    override fun wordInView(): Boolean = caretInView()

    override fun wordBox(start: Int, end: Int, out: RectF) {
      val m = rowMetrics()
      val line = docLineAt(start)
      val layout = (cache[line] ?: layoutLine(line)).layout
      val from = start - docLineStart(line)
      val to = end - docLineStart(line)
      val first = layout.rowOf(from)
      // The end of a word can be the start of the next row.
      val last = if (to > from) layout.rowOf(to - 1) else first
      // In right-to-left text the word starts at its right edge.
      val left = if (layout.rowOf(to) == first) minOf(layout.caretX(from), layout.caretX(to)) else layout.caretX(from)
      val top = viewport.lineTop(line).toFloat()
      out.set(viewport.viewX(left), top + first * m.rowHeight, viewport.viewX(left), top + (last + 1) * m.rowHeight)
      toRoot().mapRect(out)
    }

    override fun accept(id: Int): Boolean = acceptItem { first -> completions.acceptId(id, first) }

    override fun nextStop(): Boolean = moveStop(forward = true)

    override fun roomChanged() = updateStripRoom()

    override fun tapTaken(x: Float, y: Float) {
      val at = fromRoot(x, y)
      gestures.tapTaken(at[0], at[1], SystemClock.uptimeMillis())
    }

    override fun tapRepeats(x: Float, y: Float): Boolean {
      val at = fromRoot(x, y)
      return gestures.tapRepeats(at[0], at[1], SystemClock.uptimeMillis())
    }
  }

  private fun fromRoot(x: Float, y: Float): FloatArray {
    val at = floatArrayOf(x, y)
    val back = Matrix()
    if (toRoot().invert(back)) back.mapPoints(at)
    return at
  }

  // From the editor to the root of its window, through the scroll and the transform of everything between them.
  private fun toRoot(): Matrix {
    rootMatrix.reset()
    var view: View = this
    while (true) {
      val parent = view.parent as? View ?: return rootMatrix
      rootMatrix.postConcat(view.matrix)
      rootMatrix.postTranslate((view.left - parent.scrollX).toFloat(), (view.top - parent.scrollY).toFloat())
      view = parent
    }
  }

  private inner class MenuHost : EditMenu.Host {
    override fun contentRect(out: Rect) = selectionRect(out)

    override fun canCut(): Boolean = !isReadOnly && !core.selection.isEmpty

    override fun canCopy(): Boolean = !core.selection.isEmpty

    override fun canPaste(): Boolean = !isReadOnly && clipboard.text() != null

    override fun cut() = this@CodeEditorView.cut()

    override fun copy() {
      this@CodeEditorView.copy()
    }

    override fun paste() = this@CodeEditorView.paste()

    override fun selectAll() = this@CodeEditorView.selectAll()
  }

  private inner class GestureHost : GestureMachine.Host {
    override fun offsetAt(x: Float, y: Float): Int = this@CodeEditorView.offsetAt(x, y)

    override fun inGap(x: Float, y: Float): Boolean = viewport.isGapRow(viewport.rowAt(y.toInt()))

    // Runs on touch down, so this is where the grab offset and the fixed selection end are captured.
    override fun handleAt(x: Float, y: Float): GestureMachine.Handle? {
      val handle = handles.hitTest(x, y) ?: return null
      grabDy = y - handles.top(handle)
      dragFixed = if (handle == GestureMachine.Handle.Start) core.selection.max else core.selection.min
      return handle
    }

    override fun insideSelection(offset: Int): Boolean {
      val sel = core.selection
      return !sel.isEmpty && offset >= sel.min && offset <= sel.max
    }

    override val scrollsVertically: Boolean get() = isScrollEnabled

    override fun canScroll(dx: Float, dy: Float): Boolean = viewport.canScroll(dx, dy)

    override fun placeCaret(offset: Int) {
      menu.hide()
      focusKeepingPage()
      showKeyboard()
      fromOutside { at -> core.setSelection(at(offset), at(offset)) }
      showInsertionHandle()
    }

    override fun selectWord(offset: Int) {
      focusKeepingPage()
      showKeyboard()
      fromOutside { at -> core.selectWordAt(at(offset)) }
      wordAnchor = core.selection.range
    }

    // The word under the long press stays selected and the far end follows the finger by words.
    override fun extendWords(offset: Int) = fromOutside { at ->
      val to = at(offset)
      val word = core.wordRangeAt(to)
      if (to >= wordAnchor.start) {
        core.setSelection(wordAnchor.start, maxOf(word.end, wordAnchor.end))
      } else {
        core.setSelection(wordAnchor.end, word.start)
      }
    }

    override fun moveHandle(handle: GestureMachine.Handle, x: Float, y: Float) {
      menu.hide()
      val textY = y - grabDy - rowMetrics().rowHeight / 2f
      val offset = this@CodeEditorView.offsetAt(x, textY)
      fromOutside { at ->
        val to = at(offset)
        core.setSelection(if (handle == GestureMachine.Handle.Insertion) to else dragFixed, to)
      }
      if (handle == GestureMachine.Handle.Insertion) showInsertionHandle()
      showMagnifier(x, textY)
    }

    override fun endHandleDrag() {
      dismissMagnifier()
      menu.show()
    }

    override fun beginScroll() {
      menu.hide()
    }

    override fun scrollBy(dx: Float, dy: Float) = scrollByTouch(dx, dy)

    override fun endScroll(velocityX: Float, velocityY: Float) {
      scroller.release()
      fling(velocityX, velocityY)
    }

    override fun showMenu() {
      menu.show()
    }

    override fun disallowIntercept() {
      parent?.requestDisallowInterceptTouchEvent(true)
    }

    override fun holdParent() {
      isNestedScrollingEnabled = true
      startNestedScroll(View.SCROLL_AXIS_VERTICAL)
    }

    override fun releaseParent() {
      stopNestedScroll()
    }

    override fun postLongPress(delayMs: Long) {
      postDelayed(longPressRunnable, delayMs)
    }

    override fun cancelLongPress() {
      removeCallbacks(longPressRunnable)
    }
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    val widthChanged = viewport.resize(w, h)
    cache.capacity = maxOf(64, 3 * (h / rowMetrics().rowHeight + 1))
    scroller.setSize(w, h)
    var moved = widthChanged
    when {
      widthChanged -> relayout()
      viewport.clamp() -> {
        onScrolled()
        moved = true
      }
      else -> invalidate()
    }
    // In page mode a resize leaves the page alone unless it gives a short reveal its room or moved the text.
    if (oldh != 0 && isFocused && (!watchingPage || pageStillShort() || moved)) revealPending = true
  }

  // React Native lays a view out alone, and no layout of the window follows.
  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    super.onLayout(changed, left, top, right, bottom)
    if (changed) updateKeyboardInset()
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    touchX = event.x
    touchY = event.y
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        pressed = true
        if (choseStop) {
          choseStop = false
          invalidate()
        }
        if (suggestionOverlay != null) roomHold.down()
        completions.pointerDown(event.isFromSource(InputDevice.SOURCE_MOUSE))
        velocity?.recycle()
        velocity = VelocityTracker.obtain().also { it.addMovement(event) }
        if (!scroller.isFinished) scroller.abort()
        gestures.down(event.x, event.y, event.eventTime)
      }
      MotionEvent.ACTION_MOVE -> {
        velocity?.addMovement(event)
        gestures.move(event.x, event.y, event.eventTime)
      }
      MotionEvent.ACTION_UP -> {
        var vx = 0f
        var vy = 0f
        velocity?.let {
          it.addMovement(event)
          it.computeCurrentVelocity(1000, viewConfig.scaledMaximumFlingVelocity.toFloat())
          vx = it.xVelocity
          vy = it.yVelocity
          it.recycle()
        }
        velocity = null
        gestures.up(event.x, event.y, event.eventTime, vx, vy)
        pressOver()
        roomHold.up(finger = event.getToolType(0) == MotionEvent.TOOL_TYPE_FINGER && !event.isFromSource(InputDevice.SOURCE_MOUSE))
      }
      MotionEvent.ACTION_CANCEL -> {
        velocity?.recycle()
        velocity = null
        gestures.cancel()
        pressOver()
        roomHold.up(finger = event.getToolType(0) == MotionEvent.TOOL_TYPE_FINGER && !event.isFromSource(InputDevice.SOURCE_MOUSE))
      }
      else -> return super.onTouchEvent(event)
    }
    return true
  }

  // A focus that was lost during the press and did not come back ends the snippet.
  private fun pressOver() {
    pressed = false
    if (!isFocused) endSnippet()
  }

  override fun computeScroll() {
    if (!scroller.step()) return
    val start = System.nanoTime()
    // A scroll up or down leaves x to the viewport, since an edit can lower it on the way.
    val x = if (scroller.sideways) scroller.currX else viewport.scrollX
    // An axis that moved onto an edge reached it in this step.
    val moved = viewport.scrollTo(x, scroller.currY)
    val s = viewport.lastScroll
    if (moved) onScrolled()
    val v = scroller.currVelocity.toInt()
    if (scroller.flinging && v > 0) {
      val movedX = s.axes and 1 != 0
      val movedY = s.axes and 2 != 0
      if (movedY && s.y == 0) scroller.absorbTop(v)
      if (movedY && s.y == s.maxY) scroller.absorbBottom(v)
      if (movedX && s.x == 0) scroller.absorbLeft(v)
      if (movedX && s.x == s.maxX) scroller.absorbRight(v)
    }
    if (moved && debugSwitch()) Log.i(DebugSwitch.TAG, "{\"call\":\"fling\",\"us\":${(System.nanoTime() - start) / 1000}}")
    postInvalidateOnAnimation()
  }

  // A key of the system comes here before the keyboard app, which can take it and send text instead.
  override fun onKeyPreIme(keyCode: Int, event: KeyEvent): Boolean {
    if (completions.enabled) {
      if (event.action == KeyEvent.ACTION_UP) {
        completions.keyUp(keyCode)
      } else if (handlesKey(keyCode, event)) {
        completions.keyDown(keyCode, fromScreen(event))
      }
    }
    val closes = keyCode == KeyEvent.KEYCODE_ESCAPE || keyCode == KeyEvent.KEYCODE_BACK
    if (event.action == KeyEvent.ACTION_UP) {
      if (keyUp(keyCode) && closes) return true
    } else if (closes && takesCloseKey(event)) {
      return true
    }
    return super.onKeyPreIme(keyCode, event)
  }

  // Taken before the views get it, since the dialog of a React Native Modal closes when Escape or Back comes up.
  private fun takesCloseKey(event: KeyEvent): Boolean {
    if (event.repeatCount > 0) return event.keyCode == takenKey
    val taken = if (event.keyCode == KeyEvent.KEYCODE_BACK) {
      suggestionOverlay?.takesBack == true && completions.key(CompletionKey.Escape) == CompletionKeyResult.Handled
    } else {
      // A keyboard that converts letters may drop them with Escape.
      listKey(event.keyCode, event) || stopKey(event.keyCode, event, composing = snippet.active && completionHost.suspended())
    }
    took(event.keyCode, taken)
    return taken
  }

  // Another key that goes down meanwhile does not end the one that is held.
  private fun took(keyCode: Int, taken: Boolean) {
    if (taken) takenKey = keyCode else if (keyCode == takenKey) takenKey = KeyEvent.KEYCODE_UNKNOWN
  }

  // True when the list or a snippet had taken it.
  private fun keyUp(keyCode: Int): Boolean {
    if (keyCode != takenKey) return false
    takenKey = KeyEvent.KEYCODE_UNKNOWN
    return true
  }

  private fun fromScreen(event: KeyEvent): Boolean = keyFromKeyboard || KeyCommands.fromScreen(event.deviceId, event.flags)

  // A key of the open list. False when it does what it does without one.
  private fun listKey(keyCode: Int, event: KeyEvent): Boolean {
    if (!completions.open) return false
    val key = KeyCommands.completionKey(keyCode, event.metaState) ?: return false
    roomHold.typed()
    return when (completions.key(key, suggestionOverlay?.pageRows ?: 0)) {
      CompletionKeyResult.Pass -> false
      CompletionKeyResult.Handled -> {
        suggestionOverlay?.keyMoves()
        true
      }
      CompletionKeyResult.Accept -> acceptCompletion(-1)
    }
  }

  // A key of the snippet, once an open list passed on it. False when it does what it does without one.
  private fun stopKey(keyCode: Int, event: KeyEvent, composing: Boolean = false): Boolean {
    if (!snippet.active) return false
    val key = KeyCommands.snippetKey(keyCode, event.metaState, composing) ?: return false
    roomHold.typed()
    if (key != SnippetKey.End) return moveStop(forward = key == SnippetKey.Next)
    endSnippet()
    return true
  }

  // One that is held did its one thing, but for those that go through the list.
  private fun takesKey(keyCode: Int, event: KeyEvent): Boolean {
    val held = event.repeatCount > 0 && keyCode == takenKey
    val once = held && !KeyCommands.goesThroughList(keyCode)
    val taken = once || listKey(keyCode, event) || held || stopKey(keyCode, event)
    took(keyCode, taken)
    return taken
  }

  override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
    if (!handlesKey(keyCode, event)) return super.onKeyDown(keyCode, event)
    if (completions.enabled) {
      completions.onScreen = fromScreen(event)
      if (takesKey(keyCode, event)) return true
      if (KeyCommands.asksForCompletions(keyCode, event.metaState)) {
        showCompletions()
        return true
      }
    }
    val command = KeyCommands.map(keyCode, event.metaState)
    if (command?.edits == true && isReadOnly) return true
    markInputTime(event.eventTime)
    inputWork(typed = command != KeyCommand.Paste) {
      if (command != null) {
        perform(command)
      } else {
        ime.finishComposingText()
        core.typeText(String(Character.toChars(event.unicodeChar)))
      }
    }
    return true
  }

  // An unconsumed key up reaches the activity, where the RN debug client reloads JS on a double R.
  override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean {
    // One that the keyboard app sends comes only here.
    keyUp(keyCode)
    return handlesKey(keyCode, event) || super.onKeyUp(keyCode, event)
  }

  private fun handlesKey(keyCode: Int, event: KeyEvent): Boolean {
    if (KeyCommands.map(keyCode, event.metaState) != null) return true
    if (KeyCommands.asksForCompletions(keyCode, event.metaState)) return completions.enabled
    if (isReadOnly || event.isCtrlPressed || event.isAltPressed || event.isMetaPressed) return false
    val ch = event.unicodeChar
    return ch != 0 && ch and KeyCharacterMap.COMBINING_ACCENT == 0
  }

  /** Types through the keyboard path: auto closing, the indenter on a newline, typing coalescing. */
  fun typeText(text: String) {
    if (isReadOnly || text.isEmpty()) return
    inputWork {
      ime.finishComposingText()
      core.typeText(text)
    }
    revealPending = true
    invalidate()
  }

  // View.post on a detached view waits for an attach that never comes after an unmount.
  fun runOnMain(block: () -> Unit) {
    mainHandler.post(block)
  }

  fun perform(command: KeyCommand) {
    if (command.edits && isReadOnly) return
    core.asOneEdit {
      if (command.edits) ime.finishComposingText() else if (snippet.active) ime.endStep()
      when (command) {
        is KeyCommand.Vertical -> moveVertically(command)
        KeyCommand.Copy -> copy()
        KeyCommand.Cut -> cut()
        KeyCommand.Paste -> paste()
        KeyCommand.Undo -> undo()
        KeyCommand.Redo -> redo()
        else -> CoreCommands.run(core, command)
      }
    }
    revealPending = true
    invalidate()
  }

  private fun moveVertically(command: KeyCommand.Vertical) {
    val m = rowMetrics()
    val rows = if (command.page) maxOf(1, viewport.viewportHeight / m.rowHeight) else 1
    val result = CaretMover.move(core.document, geometry, core.selection.head, rows * command.direction, goalX)
    movingVertically = true
    core.setSelection(if (command.extend) core.selection.anchor else result.offset, result.offset)
    movingVertically = false
    goalX = result.goalX
  }

  override fun onCheckIsTextEditor(): Boolean = !isReadOnly

  override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
    if (isReadOnly) return null
    bridge.fillEditorInfo(outAttrs, suggestions, placeholder, core.selection, ime.surroundings(EDITOR_INFO_WINDOW, EDITOR_INFO_WINDOW))
    lastInputType = outAttrs.inputType
    recording = debugSwitch()
    val connection = EditorInputConnection(this)
    recorder = if (recording) RecordingInputConnection(connection, this) else null
    return recorder ?: connection
  }

  override fun onFocusChanged(gainFocus: Boolean, direction: Int, previouslyFocusedRect: Rect?) {
    super.onFocusChanged(gainFocus, direction, previouslyFocusedRect)
    focused = gainFocus
    watchPage()
    if (suggestionOverlay != null) updateStripRoom()
    if (gainFocus) {
      // The keyboard may already be up for another field, so its top never changes: show the caret now, as iOS does.
      revealPending = true
      restartBlink()
      invalidate()
    } else {
      ime.reset()
      completions.blur()
      // A long press can lose the focus for a moment.
      if (!pressed) endSnippet()
      if (completions.enabled && !isShown) mainHandler.post(leaveList)
      removeCallbacks(blink)
      invalidate()
    }
    onFocusListener?.invoke(gainFocus)
  }

  override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
    super.onWindowFocusChanged(hasWindowFocus)
    if (!hasWindowFocus && suggestionOverlay != null) completions.hide()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    if (dropped) return
    engine()
    followKeyboard()
    watchPage()
    watchScroll()
    suggestionOverlay?.wake()
    if (autoFocusPending) runAutoFocus()
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    stopKeyboardTracker()
    if (watchingWindow) watchWindow(false)
    suggestionOverlay?.stop()
    roomHold.clear()
    if (watchingPage) {
      watchingPage = false
      viewTreeObserver.removeOnGlobalLayoutListener(onPageLayout)
      viewTreeObserver.removeOnPreDrawListener(onPagePreDraw)
    }
    if (watchingScroll) {
      watchingScroll = false
      viewTreeObserver.removeOnScrollChangedListener(onPageScroll)
    }
    removeCallbacks(longPressRunnable)
    removeCallbacks(blink)
    removeCallbacks(hideInsertion)
    dismissMagnifier()
    menu.hide()
    ime.reset()
    pressed = false
    endSnippet()
    // No frame follows to report that the list is gone. An unmount drops the view before this runs.
    if (completions.enabled) mainHandler.post(leaveList)
    scroller.abort()
    engine?.close()
    engine = null
    search?.close()
    search = null
    snapshot?.close()
    snapshot = null
    if (dropped) {
      core.close()
      viewport.close()
      coreReleased = true
    }
  }

  /**
   * Unmount: the view never draws again. The core is freed once the view is also off the window, since the keyboard
   * still calls its connection until then.
   */
  fun close() {
    // The app's text gets the copies that wait for the end of a composed word.
    if (!coreReleased) ime.reset()
    dropped = true
    mainHandler.removeCallbacks(leaveList)
    suggestionOverlay?.stop()
    suggestionOverlay = null
    completions.close()
    snippet.reset()
    if (!isAttachedToWindow) release()
  }

  private fun release() {
    engine?.close()
    engine = null
    search?.close()
    search = null
    snapshot?.close()
    snapshot = null
    core.close()
    viewport.close()
    coreReleased = true
  }

  override fun onDraw(canvas: Canvas) {
    if (dropped) return
    drawStart = SystemClock.uptimeMillis()
    completions.flush()
    val drawNanos = System.nanoTime()
    // React Native parents leave clipChildren off, so an unclipped drawColor would cover siblings.
    canvas.clipRect(0, 0, width, height)
    canvas.drawColor(theme.background)
    if (width == 0 || height == 0) return
    val m = rowMetrics()
    // The layout's two calls of a draw: the frame, then the measure call in prepare. Until endDraw, the layout reads
    // come from them. With the debug switch on, a ninth single call throws.
    viewport.beginDraw(checksCalls = debugSwitch())
    if (revealPending) {
      revealPending = false
      revealCaret()
    }
    // One core call for the document. Until publish returns, every document read comes from it.
    var f = readFrame()
    drawFrame = f
    if (debugSwitch()) core.document.drawingThread = Thread.currentThread()
    var moved = prepare(f, m)
    // A measure call that clamps the scroll (a visible line lost rows at the end) shows lines above the frame, and
    // their own measure call can clamp again. They are laid out in this draw, so none of them shows blank.
    while (viewport.firstVisibleLine() < f.first) {
      f = readFrame()
      drawFrame = f
      if (prepare(f, m)) moved = true
    }
    // A move the measure call made reaches the scroll listener and the keyboard at the end of this draw.
    if (moved) {
      scrollDirty = true
      anchorDirty = true
    }
    val firstLine = f.first
    val lastBound = f.last
    val caretLine = f.caretLine
    val caretOnly = f.anchor == f.head
    if (highlightActiveLine && caretOnly && caretLine in firstLine..lastBound) {
      painter.drawActiveLine(canvas, caretLine, width, height)
    }
    val decorated = core.decorations.items
    if (decorated.isNotEmpty()) {
      decorationPainter.drawLineBackgrounds(canvas, decorated, viewport, firstLine, lastBound, width, height)
    }
    drawFills(canvas, f, firstLine, lastBound)
    if (decorated.isNotEmpty()) {
      val windowEnd = docLineStart(lastBound) + docLineLength(lastBound)
      clippedToText(canvas) {
        decorationPainter.drawUnderlines(canvas, decorated, rowGeometry, firstLine, windowEnd, -m.ascent)
      }
    }
    val lastLine = painter.drawText(canvas, f.lineCount, firstLine, width, height)
    drawComposing(canvas, firstLine)
    if (lineNumbers) painter.drawGutter(canvas, m, firstLine, lastLine, caretLine, height)
    if (isFocused && caretVisible && caretOnly) caretRect(m, caretLine)?.let { painter.drawCaret(canvas, it, height) }
    placeHandles(m)
    handles.draw(canvas)
    placeholder?.let { if (f.length == 0) painter.drawPlaceholder(canvas, m, it) }
    if (scroller.draw(canvas, width, height)) postInvalidateOnAnimation()
    publish(firstLine, lastLine, caretLine, m)
    viewport.endDraw()
    core.document.drawingThread = null
    drawFrame = null
    flushIme(m)
    val scrolled = scrollDirty
    if (scrollDirty) {
      scrollDirty = false
      onScrollListener?.invoke(frame)
    }
    if (contentDirty) {
      contentDirty = false
      onContentSizeListener?.invoke(lastContentWidth, lastContentHeight)
    }
    if (gapsDirty) {
      gapsDirty = false
      onGapLayoutListener?.invoke(frame.gaps)
    }
    if (selectionDirty) {
      selectionDirty = false
      onSelectionListener?.invoke(core.selection)
    }
    if ((scrolled || listScrolled) && completions.open && !caretInView()) completions.hide()
    listScrolled = false
    completions.report()
    snippet.report()
    if (!drawn) {
      drawn = true
      onFirstDraw?.let { post(it) }
    }
    if (scrolled && debugSwitch()) Log.i(DebugSwitch.TAG, "{\"call\":\"draw\",\"us\":${(System.nanoTime() - drawNanos) / 1000}}")
  }

  /**
   * Builds missing layouts for [first, last] with one highlight query per run of dirty lines: when the snapshot follows
   * the one last applied, only the lines its regions meet; otherwise every line not at its revision.
   */
  private fun readFrame(): EditorFrame {
    val usable = if (highlighter != null) snapshot else null
    if (framePairs.size < 2 * cache.size) framePairs = IntArray(2 * maxOf(cache.size, cache.capacity))
    var n = 0
    cache.forEachEntry { line, entry ->
      framePairs[2 * n] = line
      framePairs[2 * n + 1] = entry.revision
      n++
    }
    val incremental = usable != null && usable.basedOn >= 0 && usable.basedOn == appliedRevision
    return frameReader.read(core, viewport, usable?.pointer ?: 0L, appliedRevision, incremental, framePairs, n)
  }

  /**
   * Ends with the draw's measure call, which takes the rows and the width of every line laid out here. Returns true when
   * that call moved the scroll.
   */
  private fun prepare(frame: EditorFrame, m: RowMetrics): Boolean {
    // The core paints from the snapshot only when it is at the frame's revision. Otherwise its runs are the lines
    // with no layout, and those take the spans an edit kept for them.
    val consistent = highlighter != null && snapshot?.revision == frame.revision
    val revision = if (consistent) frame.revision else -1
    val runs = frame.runs
    var count = 0
    var r = 0
    // A run line's insert evicts the oldest layout, which must not be a frame line the loop has not reached yet.
    for (line in frame.first..frame.last) cache[line]
    // The spans and text of the run lines arrive in line order, one entry per line.
    var next = 0
    for (line in frame.first..frame.last) {
      while (r + 1 < runs.size && runs[r + 1] < line) r += 2
      val inRun = r + 1 < runs.size && line >= runs[r]
      val entry = cache[line]
      if (!inRun) {
        // A clean line keeps its layout and takes the revision without a query. Every line without one is in a run.
        if (entry != null && revision >= 0) entry.revision = revision
        continue
      }
      val lineSpans = frame.spans.getOrNull(next)
      next++
      val fresh: IntArray?
      if (consistent) {
        fresh = lineSpans?.takeIf { it.isNotEmpty() }
        if (entry != null && entry.spans.contentEquals(fresh)) {
          entry.revision = revision
          continue
        }
      } else {
        fresh = kept[line]
      }
      val layout = LineLayout(frame.text(line) ?: "", fresh, paint, theme, viewport.wrapWidth, core.settings.tabSize, m)
      cache.put(line, Entry(layout, fresh, if (consistent) revision else -1))
      if (3 * count + 3 > measuredLines.size) measuredLines = measuredLines.copyOf(2 * measuredLines.size)
      measuredLines[3 * count] = line
      measuredLines[3 * count + 1] = layout.rowCount
      measuredLines[3 * count + 2] = lineWidth(layout)
      count++
    }
    if (revision >= 0) {
      appliedRevision = revision
      kept.clear()
    }
    return viewport.measure(measuredLines, count, frame.first, frame.last)
  }

  /** Fills under the text in this order: the boxes of a snippet, search matches, bracket pair, selection. */
  private fun drawFills(canvas: Canvas, frame: EditorFrame, firstLine: Int, lastLine: Int) {
    canvas.save()
    canvas.clipRect(viewport.textAreaLeft, 0, width, height)
    if (snippet.active) {
      val window = Range(docLineStart(firstLine), docLineStart(lastLine + 1) - 1)
      val rowEnd = if (viewport.wrap) viewport.viewX(viewport.wrapWidth.toFloat()) else Float.MAX_VALUE
      snippetPainter.draw(canvas, snippet.stops, rowGeometry, rowMetrics(), firstLine, window, rowEnd, theme.foreground)
    }
    search?.takeIf { it.active }?.let {
      val window = Range(docLineStart(firstLine), docLineStart(lastLine + 1) - 1)
      val active = core.selection.range.takeIf { r -> !r.isEmpty }
      decorations.drawMatches(canvas, rowGeometry, it.matchesForPaint(), active, firstLine, window, theme.searchMatch, theme.searchMatchActive)
    }
    val consistent = snapshot?.takeIf { it.revision == frame.revision }
    brackets.pair(consistent, frame.revision, frame.head)?.let {
      decorations.drawBrackets(canvas, rowGeometry, it, firstLine, theme.matchingBracket)
    }
    val sel = core.selection
    if (!sel.isEmpty) decorations.drawRange(canvas, rowGeometry, sel.min, sel.max, firstLine, theme.selection)
    canvas.restore()
  }

  private fun drawComposing(canvas: Canvas, firstLine: Int) {
    val range = ime.composing ?: return
    clippedToText(canvas) {
      decorations.drawUnderline(canvas, rowGeometry, range.start, range.end, firstLine, theme.foreground, maxOf(1, dp(1f)).toFloat())
    }
  }

  private inline fun clippedToText(canvas: Canvas, block: () -> Unit) {
    canvas.save()
    canvas.clipRect(viewport.textAreaLeft, 0, width, height)
    block()
    canvas.restore()
  }

  private fun caretRect(m: RowMetrics, line: Int): RectF? = painter.caretRect(m, line, core.selection.head - docLineStart(line))

  // Whether any of the caret's row shows, above the keyboard and inside every scroller around the editor.
  private fun caretInView(): Boolean {
    val caret = caretRect(rowMetrics(), docLineAt(core.selection.head)) ?: return false
    if (caret.left < viewport.textAreaLeft || caret.left > width) return false
    var top = maxOf(caret.top.toInt(), 0)
    var bottom = minOf(caret.bottom.toInt(), height - keyboardInset)
    getLocationInWindow(windowSpot)
    top += windowSpot[1]
    bottom += windowSpot[1]
    var p = parent as? View
    while (p != null) {
      if (p.canScrollVertically(1) || p.canScrollVertically(-1)) {
        p.getLocationInWindow(windowSpot)
        top = maxOf(top, windowSpot[1])
        bottom = minOf(bottom, windowSpot[1] + p.height)
      }
      p = p.parent as? View
    }
    return top < bottom
  }

  private fun watchScroll() {
    val on = isAttachedToWindow && completions.enabled
    if (on == watchingScroll) return
    watchingScroll = on
    if (on) viewTreeObserver.addOnScrollChangedListener(onPageScroll) else viewTreeObserver.removeOnScrollChangedListener(onPageScroll)
  }

  /** Every gap in view dp, sorted by line, the full view width wide. */
  private fun gapRects(m: RowMetrics): List<GapRect> = viewport.gaps().map { gap ->
    val top = gap.top.toFloat()
    GapRect(gap.line, RectF(0f, top / density, width / density, (top + gap.rows * m.rowHeight) / density))
  }

  /** The gap under [line] in view dp from the last frame, or null. */
  fun gapRect(line: Int): RectF? = frame.gaps.firstOrNull { it.line == line }?.rect

  private fun publish(firstLine: Int, lastLine: Int, caretLine: Int, m: RowMetrics) {
    val caret = caretRect(m, caretLine)?.let { RectF(it.left / density, it.top / density, it.right / density, it.bottom / density) }
    val gaps = gapRects(m)
    if (gaps != frame.gaps) gapsDirty = true
    frame = FrameInfo(
      firstLine,
      lastLine,
      caret,
      viewport.scrollX / density,
      viewport.scrollY / density,
      viewport.contentWidth / density,
      viewport.contentHeight / density,
      gaps,
    )
    val w = (viewport.textAreaLeft + viewport.contentWidth + viewport.insetRight) / density
    val h = (viewport.insetTop + viewport.contentHeight + viewport.insetBottom - keyboardInset) / density
    if (w != lastContentWidth || h != lastContentHeight) {
      lastContentWidth = w
      lastContentHeight = h
      contentDirty = true
    }
  }

  companion object {
    // Without linear text, hinting snaps plain runs to whole pixel advances and draws faked italics at the floored size.
    private const val TEXT_FLAGS = Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG or Paint.LINEAR_TEXT_FLAG
    private const val TEXT_PADDING_DP = 8f
    private const val CARET_BLINK_MS = 500L
    private const val INSERTION_HANDLE_MS = 4000L
    private const val EDITOR_INFO_WINDOW = 2048
    private const val RECORD_TEXT_LIMIT = 1500
  }
}

/** A page scroller, its band as laid out, the lowest window y the caret's row may use, and the scroll above it. */
private class PageRoom(val scroller: View, val top: Long, val bottom: Long, val limit: Long, val above: Long) {
  /** The height the band leaves the caret's row with the scroll above the scroller at [above]. */
  fun at(above: Long): Long = minOf(bottom, limit + above) - top
}

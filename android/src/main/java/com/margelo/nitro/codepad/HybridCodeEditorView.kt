package com.margelo.nitro.codepad

import android.graphics.RectF
import android.graphics.Typeface
import android.view.View
import com.facebook.proguard.annotations.DoNotStrip
import com.facebook.react.common.assets.ReactFontManager
import com.facebook.react.uimanager.ThemedReactContext
import com.margelo.nitro.core.ArrayBuffer
import com.margelo.nitro.core.Promise
import java.nio.ByteOrder
import me.sectiontn.codepad.core.ChangeOrigin
import me.sectiontn.codepad.core.CompletionConfig
import me.sectiontn.codepad.core.CompletionDisplay
import me.sectiontn.codepad.core.CompletionKind
import me.sectiontn.codepad.core.CompletionLabels
import me.sectiontn.codepad.core.CompletionRequest
import me.sectiontn.codepad.core.Decoration
import me.sectiontn.codepad.core.Gap
import me.sectiontn.codepad.core.LineBackground
import me.sectiontn.codepad.core.Underline
import me.sectiontn.codepad.core.UnderlineStyle
import me.sectiontn.codepad.core.EditorCore
import me.sectiontn.codepad.core.EditorSettings
import me.sectiontn.codepad.core.SearchQuery
import me.sectiontn.codepad.core.TextMovement
import me.sectiontn.codepad.input.KeyCommand
import me.sectiontn.codepad.view.CodeEditorView
import me.sectiontn.codepad.view.CompletionList
import me.sectiontn.codepad.view.GapRect
import me.sectiontn.codepad.view.InputMethodBridge
import me.sectiontn.codepad.view.KindBadge
import me.sectiontn.codepad.view.PopupColors
import me.sectiontn.codepad.view.SnippetEvent
import me.sectiontn.codepad.view.ThemeColors
import me.sectiontn.codepad.view.TokenStyleColors

@DoNotStrip
class HybridCodeEditorView(val context: ThemedReactContext) : HybridCodeEditorViewSpec() {
  private val editor = CodeEditorView(context).apply {
    // Fonts linked with react-native-asset or expo-font resolve through React Native's font manager.
    typefaceResolver = { family -> ReactFontManager.getInstance().getTypeface(family, Typeface.NORMAL, context.assets) }
    // The first draw already has initialValue applied, so ref methods are valid from onReady on.
    onFirstDraw = { sendReady() }
    onScrollListener = { f ->
      onScroll?.invoke(NativeScrollEvent(f.scrollX.toDouble(), f.scrollY.toDouble(), f.contentWidth.toDouble(), f.contentHeight.toDouble()))
    }
    onSelectionListener = { s ->
      onSelectionChange?.invoke(NativeSelection(s.anchor.toDouble(), s.head.toDouble(), core.document.revision.toDouble()))
    }
    onContentSizeListener = { w, h -> onContentSizeChange?.invoke(NativeContentSize(w.toDouble(), h.toDouble())) }
    onChangeListener = { change, origin ->
      onChange?.invoke(NativeChangeEvent(change.start.toDouble(), change.end.toDouble(), change.inserted, toOrigin(origin), change.revision.toDouble()))
    }
    onTextListener = { onChangeText?.invoke(core.document.text()) }
    onCompletionRequestListener = { request, textBefore -> onCompletionRequest?.invoke(toNativeRequest(request, textBefore)) }
    onFocusListener = { focused -> if (focused) onEditorFocus?.invoke() else onEditorBlur?.invoke() }
  }
  private var loaded = false
  private var readySent = false
  private var fontDirty = false
  private var settingsDirty = false
  private var decorationsDirty = false

  override val view: View = editor

  // Not mirrored: the document owns the text after the first load and a second copy of a big file is waste.
  override var initialValue: String? = null
    set(value) {
      if (!loaded && value != null) {
        loaded = true
        editor.setInitialText(value)
        // Loading the text clears the decorations, so the current ones go back on in afterUpdate.
        decorationsDirty = decorations != null
        decorationsForced = decorationsDirty
      }
    }

  // The wrapper sends "" for an unset string prop, since Nitro rejects the null a removed prop arrives as.
  override var language: String? = null
    set(value) {
      field = value
      editor.setLanguage(value?.ifEmpty { null })
    }

  override var theme: NativeTheme? = null
    set(value) {
      if (value == field) return
      field = value
      editor.setTheme(value?.let { toColors(it) } ?: ThemeColors.default)
    }

  override var fontFamily: String? = null
    set(value) {
      field = value
      fontDirty = true
    }

  override var fontSize: Double? = null
    set(value) {
      field = value
      fontDirty = true
    }

  override var lineHeight: Double? = null
    set(value) {
      field = value
      fontDirty = true
    }

  override var lineNumbers: Boolean? = null
    set(value) {
      field = value
      editor.setLineNumbers(value ?: true)
    }

  override var softWrap: Boolean? = null
    set(value) {
      field = value
      editor.setSoftWrap(value ?: false)
    }

  override var readOnly: Boolean? = null
    set(value) {
      field = value
      editor.setReadOnly(value ?: false)
    }

  override var highlightActiveLine: Boolean? = null
    set(value) {
      field = value
      editor.setHighlightActiveLine(value ?: true)
    }

  override var matchBrackets: Boolean? = null
    set(value) {
      field = value
      editor.setMatchBrackets(value ?: true)
    }

  override var placeholder: String? = null
    set(value) {
      field = value
      editor.setPlaceholder(value?.ifEmpty { null })
    }

  override var scrollEnabled: Boolean? = null
    set(value) {
      field = value
      editor.setScrollEnabled(value ?: true)
    }

  override var contentInsets: NativeInsets? = null
    set(value) {
      if (value == field) return
      field = value
      editor.setContentInsets(
        (value?.top ?: 0.0).toFloat(),
        (value?.bottom ?: 0.0).toFloat(),
        (value?.left ?: 0.0).toFloat(),
        (value?.right ?: 0.0).toFloat(),
      )
    }

  override var textPadding: Double? = null
    set(value) {
      field = value
      editor.setTextPadding((value ?: 8.0).toFloat())
    }

  override var avoidKeyboard: Boolean? = null
    set(value) {
      field = value
      editor.setAvoidKeyboard(value ?: false)
    }

  override var keyboardOffset: Double? = null
    set(value) {
      field = value
      editor.setKeyboardOffset((value ?: 0.0).toFloat())
    }

  override var suggestions: NativeSuggestions? = null
    set(value) {
      field = value
      editor.setSuggestions(
        when (value) {
          NativeSuggestions.FORCEOFF -> InputMethodBridge.Suggestions.ForceOff
          NativeSuggestions.ON -> InputMethodBridge.Suggestions.On
          else -> InputMethodBridge.Suggestions.Off
        },
      )
    }

  override var autoFocus: Boolean? = null
    set(value) {
      field = value
      editor.setAutoFocus(value ?: false)
    }

  override var tabSize: Double? = null
    set(value) {
      field = value
      settingsDirty = true
    }

  override var insertSpaces: Boolean? = null
    set(value) {
      field = value
      settingsDirty = true
    }

  override var autoIndent: Boolean? = null
    set(value) {
      field = value
      settingsDirty = true
    }

  override var autoCloseBrackets: Boolean? = null
    set(value) {
      field = value
      settingsDirty = true
    }

  override var onReady: (() -> Unit)? = null

  override var onScroll: ((NativeScrollEvent) -> Unit)? = null

  override var onSelectionChange: ((NativeSelection) -> Unit)? = null

  override var onChange: ((NativeChangeEvent) -> Unit)? = null

  override var onChangeText: ((String) -> Unit)? = null

  override var onEditorFocus: (() -> Unit)? = null

  override var onEditorBlur: (() -> Unit)? = null

  override var onContentSizeChange: ((NativeContentSize) -> Unit)? = null

  override fun onDropView() = editor.close()

  override fun afterUpdate() {
    if (fontDirty) {
      fontDirty = false
      editor.setFont(fontFamily?.ifEmpty { null }, (fontSize ?: 14.0).toFloat(), (lineHeight ?: 1.4).toFloat())
    }
    if (settingsDirty) {
      settingsDirty = false
      editor.setEditorSettings(EditorSettings((tabSize ?: 4.0).toInt(), insertSpaces ?: true, autoIndent ?: true, autoCloseBrackets ?: true))
    }
    if (completionsDirty) {
      completionsDirty = false
      editor.setCompletions(completions?.let(::toConfig) ?: CompletionConfig())
    }
    if (decorationsDirty) {
      decorationsDirty = false
      val revision = (decorationsRevision ?: -1.0).toInt()
      if (decorationsGate.admit(decorations, revision, force = decorationsForced)) {
        editor.setDecorations(decorations?.mapNotNull(::toDecoration) ?: emptyList(), revision)
      }
      decorationsForced = false
    }
  }

  private val decorationsGate = DecorationsGate()
  private var decorationsForced = false

  override var decorations: Array<NativeDecoration>? = null
    set(value) {
      field = value
      decorationsDirty = true
    }

  override var decorationsRevision: Double? = null
    set(value) {
      field = value
      decorationsDirty = true
    }

  override var onGapLayout: ((gaps: Array<NativeGap>) -> Unit)? = null
    set(value) {
      field = value
      editor.onGapLayoutListener = value?.let { cb -> { gaps -> cb(gaps.map(::toNativeGap).toTypedArray()) } }
    }

  override fun getGapRect(line: Double): NativeRect? = editor.gapRect(line.toInt())?.let(::toNativeRect)

  private fun toNativeRect(r: RectF): NativeRect = NativeRect(r.left.toDouble(), r.top.toDouble(), r.width().toDouble(), r.height().toDouble())

  private fun toNativeGap(g: GapRect): NativeGap = NativeGap(g.line.toDouble(), toNativeRect(g.rect))

  // An item whose color does not parse is dropped, like an empty range.
  private fun toDecoration(d: NativeDecoration): Decoration? = when (d.kind) {
    NativeDecorationKind.UNDERLINE -> ThemeColors.parseColorOrNull(d.color)?.let {
      val style = if (d.style == NativeUnderlineStyle.WAVY) UnderlineStyle.Wavy else UnderlineStyle.Solid
      Underline(d.start.toInt(), d.end.toInt(), it, style, d.thickness.toFloat(), d.offset.toFloat())
    }
    NativeDecorationKind.GAP -> Gap(d.line.toInt(), d.rows.toInt())
    NativeDecorationKind.LINEBACKGROUND -> ThemeColors.parseColorOrNull(d.color)?.let { LineBackground(d.line.toInt(), it) }
  }

  private fun sendReady() {
    if (readySent) return
    readySent = true
    onReady?.invoke()
  }

  override fun getText(): String = editor.core.let { c -> c.read { c.document.text() } }

  override fun getLength(): Double = editor.core.let { c -> c.read { c.document.length.toDouble() } }

  override fun getLineCount(): Double = editor.core.let { c -> c.read { c.document.lineCount.toDouble() } }

  override fun getLine(index: Double): String = editor.core.let { c -> c.read { c.document.line(index.toInt()).toString() } }

  override fun getRevision(): Double = editor.core.let { c -> c.read { c.document.revision.toDouble() } }

  override fun getSelection(): NativeSelection = editor.core.let { c ->
    c.read {
      val s = c.selection
      NativeSelection(s.anchor.toDouble(), s.head.toDouble(), c.document.revision.toDouble())
    }
  }

  override fun getTextInRange(start: Double, end: Double): String =
    editor.core.let { c -> c.read { c.document.text(start.toInt(), end.toInt()) } }

  override fun offsetToPosition(offset: Double): NativePosition = editor.core.let { c ->
    c.read {
      val p = c.document.offsetToPosition(offset.toInt())
      NativePosition(p.line.toDouble(), p.column.toDouble())
    }
  }

  override fun positionToOffset(line: Double, column: Double): Double =
    editor.core.let { c -> c.read { c.document.positionToOffset(line.toInt(), column.toInt()).toDouble() } }

  // Both read the frame the main thread published after its last draw.
  override fun getCursorRect(): NativeRect? = editor.frame.caret?.let {
    NativeRect(it.left.toDouble(), it.top.toDouble(), it.width().toDouble(), it.height().toDouble())
  }

  override fun getVisibleLines(): NativeVisibleLines =
    editor.frame.let { NativeVisibleLines(it.firstLine.toDouble(), it.lastLine.toDouble()) }

  override fun isFocused(): Boolean = editor.focused

  // Stack size reads without the lock, a benign race like selection.
  override fun canUndo(): Boolean = editor.core.canUndo

  override fun canRedo(): Boolean = editor.core.canRedo

  override fun setText(text: String, keepHistory: Boolean): Promise<Unit> = onMain { editor.setText(text, keepHistory) }

  override fun setSelection(anchor: Double, head: Double): Promise<Unit> = onMain { editor.setSelection(anchor.toInt(), head.toInt()) }

  override fun selectAll(): Promise<Unit> = onMain { editor.selectAll() }

  override fun scrollToLine(line: Double, animated: Boolean): Promise<Unit> = onMain { editor.scrollToLine(line.toInt(), animated) }

  override fun revealSelection(): Promise<Unit> = onMain { editor.revealSelection() }

  override fun insertText(text: String): Promise<Unit> = onMain { editor.insertText(text) }

  override fun replaceRange(start: Double, end: Double, text: String): Promise<Unit> =
    onMain { editor.replaceRange(start.toInt(), end.toInt(), text) }

  override fun undo(): Promise<Unit> = onMain { editor.undo() }

  override fun redo(): Promise<Unit> = onMain { editor.redo() }

  override fun indent(): Promise<Unit> = onMain { editor.core.indent() }

  override fun outdent(): Promise<Unit> = onMain { editor.core.outdent() }

  override fun cut(): Promise<Unit> = onMain { editor.cut(ChangeOrigin.Api) }

  override fun copy(): Promise<Unit> = onMain { editor.copy() }

  override fun paste(): Promise<Unit> = onMain { editor.paste(ChangeOrigin.Api) }

  override fun setSearch(query: NativeSearchQuery): Promise<NativeSearchResult> = deferred { promise ->
    editor.setSearch(SearchQuery(query.text, query.regex, query.caseSensitive, query.wholeWord))
    editor.whenSearchFresh { promise.resolve(NativeSearchResult(editor.matchCount.toDouble(), editor.matchLimited)) }
  }

  override fun findNext(): Promise<NativeSearchHit> = deferred { promise ->
    editor.whenSearchFresh { promise.resolve(toHit(editor.findNext())) }
  }

  override fun findPrevious(): Promise<NativeSearchHit> = deferred { promise ->
    editor.whenSearchFresh { promise.resolve(toHit(editor.findPrevious())) }
  }

  override fun replaceCurrent(text: String): Promise<Boolean> = deferred { promise ->
    editor.whenSearchFresh { promise.resolve(editor.replaceCurrent(text)) }
  }

  override fun replaceAll(text: String): Promise<Double> = deferred { promise ->
    editor.whenSearchFresh { promise.resolve(editor.replaceAll(text).toDouble()) }
  }

  override fun clearSearch(): Promise<Unit> = onMain { editor.clearSearch() }

  override fun moveCaret(direction: NativeCaretDirection, select: Boolean): Promise<Unit> = onMain { editor.perform(toCommand(direction, select)) }

  override fun typeText(text: String): Promise<Unit> = onMain { editor.typeText(text) }

  override fun deleteBackward(): Promise<Unit> = onMain { editor.perform(KeyCommand.Backspace) }

  override fun deleteForward(): Promise<Unit> = onMain { editor.perform(KeyCommand.Delete) }

  private var completionsDirty = false

  override var completions: NativeCompletionOptions? = null
    set(value) {
      if (value == field) return
      field = value
      completionsDirty = true
    }

  override var onCompletionRequest: ((r: NativeCompletionRequest) -> Unit)? = null

  // The editor reads the rows only for a listener.
  override var onCompletionsChange: ((e: NativeCompletions) -> Unit)? = null
    set(value) {
      field = value
      editor.onCompletionsListener = value?.let { cb -> { list -> cb(toNativeList(list)) } }
    }

  override var onSnippetChange: ((e: NativeSnippet) -> Unit)? = null
    set(value) {
      field = value
      editor.onSnippetListener = value?.let { cb -> { snippet -> cb(toNativeSnippet(snippet)) } }
    }

  // Copied here, since the buffer belongs to JavaScript and its memory is gone once this returns.
  override fun answerCompletions(id: Double, items: ArrayBuffer, text: String, incomplete: Boolean) {
    val ints = IntArray(items.size / Int.SIZE_BYTES)
    if (ints.isNotEmpty()) items.getBuffer(false).order(ByteOrder.nativeOrder()).asIntBuffer().get(ints)
    editor.runOnMain { editor.answerCompletions(id.toInt(), ints, text, incomplete) }
  }

  override fun showCompletions(): Promise<Unit> = onMain { editor.showCompletions() }

  override fun hideCompletions(): Promise<Unit> = onMain { editor.hideCompletions() }

  override fun selectCompletion(index: Double): Promise<Unit> = onMain { editor.selectCompletion(toRow(index)) }

  override fun acceptCompletion(index: Double): Promise<Boolean> = deferred { it.resolve(editor.acceptCompletion(toRow(index))) }

  override fun nextSnippetStop(): Promise<Boolean> = deferred { it.resolve(editor.moveStop(forward = true)) }

  override fun previousSnippetStop(): Promise<Boolean> = deferred { it.resolve(editor.moveStop(forward = false)) }

  private fun toConfig(o: NativeCompletionOptions): CompletionConfig = CompletionConfig(
    enabled = o.enabled,
    builtIn = o.builtIn,
    provider = o.provider,
    triggerCharacters = o.triggerCharacters,
    minLength = o.minLength.toInt(),
    display = when (o.display) {
      NativeCompletionDisplay.AUTO -> CompletionDisplay.Auto
      NativeCompletionDisplay.POPUP -> CompletionDisplay.Popup
      NativeCompletionDisplay.STRIP -> CompletionDisplay.Strip
      NativeCompletionDisplay.NONE -> CompletionDisplay.App
    },
    labels = CompletionLabels(o.labels.loading, o.labels.empty, o.labels.counts.asList(), o.labels.kinds.asList(), o.labels.next, o.labels.done),
  )

  // The app's number as it is. NaN and a fraction are no row, where toInt would make them one.
  private fun toRow(index: Double): Int = index.toInt().takeIf { it.toDouble() == index } ?: NO_ROW

  private fun toNativeList(list: CompletionList): NativeCompletions = NativeCompletions(
    open = list.open,
    rows = list.rows.map { NativeCompletionRow(it.index.toDouble(), it.label, toNativeKind(it.kind)) }.toTypedArray(),
    total = list.total.toDouble(),
    selected = list.selected.toDouble(),
    start = list.start.toDouble(),
    end = list.end.toDouble(),
    rect = list.place.let { NativeRect(it.x.toDouble(), it.y.toDouble(), it.width.toDouble(), it.height.toDouble()) },
    loading = list.loading,
  )

  // One that is over says nothing but that.
  private fun toNativeSnippet(s: SnippetEvent?): NativeSnippet = NativeSnippet(
    active = s != null,
    start = (s?.range?.start ?: 0).toDouble(),
    end = (s?.range?.end ?: 0).toDouble(),
    hasPrevious = s?.hasPrevious ?: false,
    last = s?.last ?: false,
  )

  private fun toNativeRequest(request: CompletionRequest?, textBefore: String): NativeCompletionRequest = NativeCompletionRequest(
    id = (request?.id ?: 0).toDouble(),
    word = request?.word ?: "",
    start = (request?.range?.start ?: 0).toDouble(),
    end = (request?.range?.end ?: 0).toDouble(),
    line = (request?.position?.line ?: 0).toDouble(),
    column = (request?.position?.column ?: 0).toDouble(),
    textBefore = textBefore,
    language = request?.languageId ?: "",
    inside = when (request?.inside) {
      CompletionRequest.Inside.String -> NativeCompletionInside.STRING
      CompletionRequest.Inside.Comment -> NativeCompletionInside.COMMENT
      CompletionRequest.Inside.Text -> NativeCompletionInside.TEXT
      CompletionRequest.Inside.Code, null -> NativeCompletionInside.CODE
    },
    reason = when (request?.reason) {
      CompletionRequest.Reason.Character -> NativeCompletionReason.CHARACTER
      CompletionRequest.Reason.Manual -> NativeCompletionReason.MANUAL
      CompletionRequest.Reason.Typing, null -> NativeCompletionReason.TYPING
    },
    revision = (request?.revision ?: 0).toDouble(),
  )

  private fun toNativeKind(kind: CompletionKind): NativeCompletionKind = when (kind) {
    CompletionKind.Function -> NativeCompletionKind.FUNCTION
    CompletionKind.Method -> NativeCompletionKind.METHOD
    CompletionKind.Variable -> NativeCompletionKind.VARIABLE
    CompletionKind.Constant -> NativeCompletionKind.CONSTANT
    CompletionKind.Property -> NativeCompletionKind.PROPERTY
    CompletionKind.Class -> NativeCompletionKind.CLASS
    CompletionKind.Type -> NativeCompletionKind.TYPE
    CompletionKind.Module -> NativeCompletionKind.MODULE
    CompletionKind.Keyword -> NativeCompletionKind.KEYWORD
    CompletionKind.Snippet -> NativeCompletionKind.SNIPPET
    CompletionKind.Text -> NativeCompletionKind.TEXT
  }

  private fun toCommand(direction: NativeCaretDirection, select: Boolean): KeyCommand = when (direction) {
    NativeCaretDirection.LEFT -> KeyCommand.Move(TextMovement.Unit.Char, false, select)
    NativeCaretDirection.RIGHT -> KeyCommand.Move(TextMovement.Unit.Char, true, select)
    NativeCaretDirection.WORDLEFT -> KeyCommand.Move(TextMovement.Unit.Word, false, select)
    NativeCaretDirection.WORDRIGHT -> KeyCommand.Move(TextMovement.Unit.Word, true, select)
    NativeCaretDirection.LINESTART -> KeyCommand.Move(TextMovement.Unit.LineStart, false, select)
    NativeCaretDirection.LINEEND -> KeyCommand.Move(TextMovement.Unit.LineEnd, true, select)
    NativeCaretDirection.DOCUMENTSTART -> KeyCommand.Move(TextMovement.Unit.DocStart, false, select)
    NativeCaretDirection.DOCUMENTEND -> KeyCommand.Move(TextMovement.Unit.DocEnd, true, select)
    NativeCaretDirection.UP -> KeyCommand.Vertical(-1, false, select)
    NativeCaretDirection.DOWN -> KeyCommand.Vertical(1, false, select)
    NativeCaretDirection.PAGEUP -> KeyCommand.Vertical(-1, true, select)
    NativeCaretDirection.PAGEDOWN -> KeyCommand.Vertical(1, true, select)
  }

  private fun toHit(hit: EditorCore.SearchHit?): NativeSearchHit =
    NativeSearchHit(hit?.index?.toDouble() ?: -1.0, hit?.total?.toDouble() ?: 0.0)

  /** Runs [block] on the main thread with the promise it must settle; a thrown exception rejects it. */
  private fun <T> deferred(block: (Promise<T>) -> Unit): Promise<T> {
    val promise = Promise<T>()
    editor.runOnMain {
      try {
        block(promise)
      } catch (e: IllegalArgumentException) {
        promise.reject(ApiError(e.message ?: "invalid argument"))
      } catch (e: Exception) {
        promise.reject(e)
      }
    }
    return promise
  }

  /** Crosses to JS as its bare message: fbjni appends the Java stack and class name to any other throwable. */
  private class ApiError(message: String) : RuntimeException(message, null, false, false) {
    override fun toString(): String = message ?: ""
  }

  override fun focus(): Promise<Unit> = onMain { editor.focus() }

  override fun blur(): Promise<Unit> = onMain { editor.blur() }

  /** React Native's view commands, which its TextInputState sends to a registered field. Runs on the main thread. */
  fun receiveCommand(command: String): Boolean = when (command) {
    "focus" -> {
      editor.focus()
      true
    }
    "blur" -> {
      editor.blur()
      true
    }
    else -> false
  }

  private fun toOrigin(origin: ChangeOrigin): NativeChangeOrigin = when (origin) {
    ChangeOrigin.Input -> NativeChangeOrigin.INPUT
    ChangeOrigin.Api -> NativeChangeOrigin.API
    ChangeOrigin.Undo -> NativeChangeOrigin.UNDO
    ChangeOrigin.Redo -> NativeChangeOrigin.REDO
  }

  /** Write methods run on the main thread and resolve once the change is applied and a redraw is queued. */
  private fun onMain(block: () -> Unit): Promise<Unit> = deferred { promise ->
    block()
    editor.invalidate()
    promise.resolve(Unit)
  }

  private fun toColors(t: NativeTheme): ThemeColors = ThemeColors(
    background = ThemeColors.parseColor(t.background),
    foreground = ThemeColors.parseColor(t.foreground),
    gutterBackground = ThemeColors.parseColor(t.gutterBackground),
    gutterForeground = ThemeColors.parseColor(t.gutterForeground),
    gutterActiveForeground = ThemeColors.parseColor(t.gutterActiveForeground),
    activeLine = ThemeColors.parseColor(t.activeLine),
    selection = ThemeColors.parseColor(t.selection),
    cursor = ThemeColors.parseColor(t.cursor),
    matchingBracket = ThemeColors.parseColor(t.matchingBracket),
    searchMatch = ThemeColors.parseColor(t.searchMatch),
    searchMatchActive = ThemeColors.parseColor(t.searchMatchActive),
    tokens = t.tokens.mapValues { (_, s) -> TokenStyleColors(ThemeColors.parseColor(s.color), s.bold, s.italic) },
    popup = t.popup?.let(::toPopupColors),
  )

  private fun toPopupColors(p: NativePopupColors): PopupColors = PopupColors(
    background = ThemeColors.parseColor(p.background),
    foreground = ThemeColors.parseColor(p.foreground),
    selectedForeground = ThemeColors.parseColor(p.selectedForeground),
    detail = ThemeColors.parseColor(p.detail),
    selectedDetail = ThemeColors.parseColor(p.selectedDetail),
    border = ThemeColors.parseColor(p.border),
    selected = ThemeColors.parseColor(p.selected),
    match = ThemeColors.parseColor(p.match),
    selectedMatch = ThemeColors.parseColor(p.selectedMatch),
    badges = p.badges.map { KindBadge.of(it.letter, it.color, it.selectedColor, it.fill) },
  )

  private companion object {
    // No row of a list and not -1 either, which means the highlighted one.
    const val NO_ROW = -2
  }
}

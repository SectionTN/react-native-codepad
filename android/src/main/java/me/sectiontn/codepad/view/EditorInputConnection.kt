package me.sectiontn.codepad.view

import android.os.Build
import android.text.TextUtils
import android.view.KeyEvent
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.SurroundingText
import android.view.inputmethod.TextAttribute
import androidx.annotation.RequiresApi
import me.sectiontn.codepad.input.ImeSession

/** Unwraps framework types for [ImeSession] and routes editor actions to the view. */
class EditorInputConnection(private val view: CodeEditorView) : BaseInputConnection(view, false) {
  private val session: ImeSession get() = view.ime

  // False once a dropped view freed its core. A keyboard call queued before the detach can still arrive.
  private val live: Boolean get() = !view.coreReleased

  // Lines in one piece come from the keyboard's clipboard. A shorter paste looks like a word it finished.
  override fun commitText(text: CharSequence?, newCursorPosition: Int): Boolean {
    val value = text?.toString() ?: ""
    return edit(typed = value.length < 2 || '\n' !in value) { session.commitText(value, newCursorPosition) }
  }

  override fun setComposingText(text: CharSequence?, newCursorPosition: Int): Boolean =
    edit { session.setComposingText(text?.toString() ?: "", newCursorPosition) }

  override fun setComposingRegion(start: Int, end: Int): Boolean = edit(typed = false) { session.setComposingRegion(start, end) }

  // Keyboards also send this with nothing to finish. No draw follows, so it must not start the latency timer.
  override fun finishComposingText(): Boolean = edit(timed = session.composing != null, typed = false) { session.finishComposingText() }

  @RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
  override fun replaceText(start: Int, end: Int, text: CharSequence, newCursorPosition: Int, textAttribute: TextAttribute?): Boolean =
    edit { session.replaceText(start, end, text.toString(), newCursorPosition) }

  override fun deleteSurroundingText(beforeLength: Int, afterLength: Int): Boolean =
    edit { session.deleteSurroundingText(beforeLength, afterLength) }

  override fun deleteSurroundingTextInCodePoints(beforeLength: Int, afterLength: Int): Boolean =
    edit { session.deleteSurroundingTextInCodePoints(beforeLength, afterLength) }

  override fun setSelection(start: Int, end: Int): Boolean = edit(typed = false) { session.setSelection(start, end) }

  override fun getTextBeforeCursor(n: Int, flags: Int): CharSequence = if (live) session.textBeforeCursor(n) else ""

  override fun getTextAfterCursor(n: Int, flags: Int): CharSequence = if (live) session.textAfterCursor(n) else ""

  override fun getSelectedText(flags: Int): CharSequence? = if (live) session.selectedText() else null

  @RequiresApi(Build.VERSION_CODES.S)
  override fun getSurroundingText(beforeLength: Int, afterLength: Int, flags: Int): SurroundingText {
    if (!live) return SurroundingText("", 0, 0, 0)
    val w = session.surroundings(beforeLength, afterLength)
    return SurroundingText(w.text, w.selStart, w.selEnd, w.offset)
  }

  override fun beginBatchEdit(): Boolean = live && session.beginBatchEdit()

  override fun endBatchEdit(): Boolean {
    if (!live) return false
    val more = session.endBatchEdit()
    if (!more) view.onImeBatchEnded()
    return more
  }

  // Dispatched straight to the view, so the key lands before the keyboard's next call reads the text.
  override fun sendKeyEvent(event: KeyEvent): Boolean = live && view.dispatchKeyFromKeyboard(event)

  override fun performEditorAction(actionCode: Int): Boolean = edit { session.key { view.insertNewlineFromIme() } }

  override fun performContextMenuAction(id: Int): Boolean {
    if (!live) return false
    when (id) {
      android.R.id.selectAll -> view.selectAll()
      android.R.id.cut -> view.cut()
      android.R.id.copy -> view.copy()
      android.R.id.paste -> view.paste()
      android.R.id.undo -> view.undo()
      android.R.id.redo -> view.redo()
      else -> return false
    }
    return true
  }

  override fun requestCursorUpdates(cursorUpdateMode: Int): Boolean {
    if (!live) return false
    view.requestCursorUpdates(cursorUpdateMode)
    return true
  }

  @RequiresApi(Build.VERSION_CODES.TIRAMISU)
  override fun requestCursorUpdates(cursorUpdateMode: Int, cursorUpdateFilter: Int): Boolean = requestCursorUpdates(cursorUpdateMode)

  override fun getCursorCapsMode(reqModes: Int): Int {
    if (!live) return 0
    val w = session.window(CAPS_WINDOW, 0)
    return TextUtils.getCapsMode(w.text, w.selStart, reqModes)
  }

  override fun clearMetaKeyStates(states: Int): Boolean = true

  override fun closeConnection() {
    if (live) session.reset()
    super.closeConnection()
  }

  private fun edit(timed: Boolean = true, typed: Boolean = true, block: () -> Boolean): Boolean {
    if (!live) return false
    if (timed) view.markInputTime()
    return view.keyboardWork(typed, block)
  }

  private companion object {
    const val CAPS_WINDOW = 512
  }
}

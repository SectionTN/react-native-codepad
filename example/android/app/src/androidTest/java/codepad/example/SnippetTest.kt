package codepad.example

import android.os.SystemClock
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import me.sectiontn.codepad.core.Change
import me.sectiontn.codepad.core.CompletionConfig
import me.sectiontn.codepad.core.CompletionDisplay
import me.sectiontn.codepad.core.CompletionLabels
import me.sectiontn.codepad.core.CompletionRequest
import me.sectiontn.codepad.core.Range
import me.sectiontn.codepad.core.Selection
import me.sectiontn.codepad.view.CodeEditorView
import me.sectiontn.codepad.view.KindBadge
import me.sectiontn.codepad.view.PopupColors
import me.sectiontn.codepad.view.SnippetEvent
import me.sectiontn.codepad.view.ThemeColors
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** The placeholders of an accepted suggestion, with keys, an input connection and the bar on a real keyboard. */
@RunWith(AndroidJUnit4::class)
class SnippetTest {
  private val loop = "for (let \${1:i} = 0; \$1 < \${2:count}; \$1++) {\n  \$0\n}"
  private val events = ArrayList<SnippetEvent?>()
  private val changes = ArrayList<Change>()
  private var request: CompletionRequest? = null

  private fun open(s: ActivityScenario<TestActivity>, display: CompletionDisplay = CompletionDisplay.Auto): CodeEditorView {
    val editor = s.editor()
    waitForWindowFocus(editor)
    onMain {
      val popup = PopupColors(-1, -1, -1, -1, -1, 0xFFD8D8D9.toInt(), -1, -1, -1, listOf(KindBadge("", -1, -1, 0)))
      editor.setTheme(
        with(ThemeColors.default) {
          ThemeColors(
            background, foreground, gutterBackground, gutterForeground, gutterActiveForeground, activeLine, selection, cursor,
            matchingBracket, searchMatch, searchMatchActive, emptyMap(), popup,
          )
        },
      )
      editor.setInitialText("")
      editor.onSnippetListener = { events.add(it) }
      editor.onChangeListener = { change, _ -> changes.add(change) }
      editor.onCompletionRequestListener = { next, _ -> request = next }
      complete(editor, display)
      editor.requestFocus()
    }
    waitForFrames()
    return editor
  }

  private fun complete(editor: CodeEditorView, display: CompletionDisplay, enabled: Boolean = true) {
    val labels = CompletionLabels("Loading", "Nothing", List(100) { "${it + 1} words" }, List(11) { "" }, "Next", "Done")
    editor.setCompletions(CompletionConfig(enabled = enabled, builtIn = false, provider = true, display = display, labels = labels))
  }

  /** Accepts [text] at the caret, which selects its first stop. */
  private fun accept(editor: CodeEditorView, text: String) {
    onMain { editor.showCompletions() }
    val deadline = SystemClock.uptimeMillis() + 3000
    while (onMain { request } == null) {
      assertTrue("the provider was never asked", SystemClock.uptimeMillis() < deadline)
      SystemClock.sleep(20)
    }
    onMain {
      editor.answerCompletions(request!!.id, intArrayOf(4, text.length, -1, -1, -1, 9, 1, -1, -1, 0), "fold$text", false)
      assertTrue(editor.acceptCompletion(-1))
      changes.clear()
    }
    waitForFrames()
  }

  private fun picked(editor: CodeEditorView) = editor.core.selection.let { editor.core.document.text(it.min, it.max) }

  private fun connect(editor: CodeEditorView): InputConnection = editor.onCreateInputConnection(EditorInfo())!!

  private fun shift(editor: CodeEditorView, code: Int) {
    val now = SystemClock.uptimeMillis()
    for (action in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) {
      editor.dispatchKeyEvent(KeyEvent(now, now, action, code, 0, KeyEvent.META_SHIFT_ON, 1000, 0))
    }
  }

  private fun chip(editor: CodeEditorView): TextView? = editor.snippetBar?.takeIf { it.visibility == View.VISIBLE }?.let { find(it) }

  private fun find(view: View): TextView? {
    if (view is TextView) return view
    if (view is ViewGroup) for (i in 0 until view.childCount) find(view.getChildAt(i))?.let { return it }
    return null
  }

  @Test
  fun tabMovesTypingFillsTheCopiesAndTheAppHearsOfEachStop() {
    launch().use { s ->
      val editor = open(s)
      accept(editor, loop)
      onMain {
        assertEquals("i", picked(editor))
        connect(editor).commitText("row", 1)
        assertEquals("for (let row = 0; row < count; row++) {\n  \n}", editor.core.document.text())
      }
      waitForFrames()
      onMain { press(editor, KeyEvent.KEYCODE_TAB) }
      waitForFrames()
      onMain {
        assertEquals("count", picked(editor))
        shift(editor, KeyEvent.KEYCODE_TAB)
        assertEquals("row", picked(editor))
        repeat(2) { press(editor, KeyEvent.KEYCODE_TAB) }
        assertFalse(editor.core.snippets.state.active)
      }
      waitForFrames()
      onMain {
        assertEquals(SnippetEvent(Range(9, 10), hasPrevious = false, last = false), events.first())
        assertTrue(SnippetEvent(Range(24, 29), hasPrevious = true, last = true) in events)
        assertNull(events.last())
        assertEquals(1, events.count { it == null })
      }
    }
  }

  @Test
  fun escapeBeforeTheKeyboardAppEndsItAndBackDoesNot() {
    launch().use { s ->
      val editor = open(s)
      accept(editor, loop)
      onMain {
        assertFalse(editor.dispatchKeyEventPreIme(key(KeyEvent.KEYCODE_BACK)))
        assertFalse(editor.dispatchKeyEventPreIme(key(KeyEvent.KEYCODE_BACK, KeyEvent.ACTION_UP)))
        assertTrue(editor.core.snippets.state.active)
        assertTrue(editor.dispatchKeyEventPreIme(key(KeyEvent.KEYCODE_ESCAPE)))
        assertTrue(editor.dispatchKeyEventPreIme(key(KeyEvent.KEYCODE_ESCAPE, KeyEvent.ACTION_UP)))
        assertFalse(editor.core.snippets.state.active)
        assertEquals("i", picked(editor))
        assertFalse("the next one is for the screen", editor.dispatchKeyEventPreIme(key(KeyEvent.KEYCODE_ESCAPE)))
      }
    }
  }

  // The word goes into the copy above the caret when it ends, which moves the text under every offset from before.
  @Test
  fun aWordComposedInALaterCopyKeepsItsCaretAfterAnEditOfTheApp() {
    launch().use { s ->
      val editor = open(s)
      accept(editor, "function \${1:aa}() {\n  one;\n  return \$1;\n}")
      onMain {
        val before = editor.core.document.text()
        val at = before.lastIndexOf("aa")
        editor.setSelection(at, at + 2)
        val keyboard = connect(editor)
        keyboard.setComposingText("co", 1)
        draw(editor)
        val one = editor.core.document.text().indexOf("one")
        editor.replaceRange(one, one + 3, "two")
        for (word in listOf("cou", "coun", "count")) {
          keyboard.setComposingText(word, 1)
          draw(editor)
          assertEquals(word, keyboard.getTextBeforeCursor(word.length, 0).toString())
          val caret = editor.core.document.text().lastIndexOf(word) + word.length
          assertEquals(Selection(caret, caret), editor.core.selection)
        }
        keyboard.finishComposingText()
        keyboard.commitText("Q", 1)
        val text = "function countQ() {\n  two;\n  return countQ;\n}"
        assertEquals(text, editor.core.document.text())
        val heard = changes.fold(before) { t, c -> t.replaceRange(c.start, c.end, c.inserted) }
        assertEquals("the changes the app got make the same text", text, heard)
      }
    }
  }

  @Test
  fun readOnlyABlurAndNoCompletionsEndIt() {
    launch().use { s ->
      val editor = open(s)
      val ends = listOf<(CodeEditorView) -> Unit>({ it.setReadOnly(true) }, { it.clearFocus() }, { complete(it, CompletionDisplay.Auto, enabled = false) })
      for (end in ends) {
        onMain {
          request = null
          editor.setReadOnly(false)
          complete(editor, CompletionDisplay.Auto)
          editor.setText("", false)
          editor.requestFocus()
        }
        waitForFrames()
        accept(editor, loop)
        onMain {
          assertTrue(editor.core.snippets.state.active)
          end(editor)
          assertFalse(editor.core.snippets.state.active)
        }
        waitForFrames()
        onMain { assertNull(events.last()) }
      }
    }
  }

  @Test
  fun theBarStandsOnTheKeyboardAndATapOnItGoesOn() {
    launch().use { s ->
      val editor = open(s, CompletionDisplay.Popup)
      onMain { editor.focus() }
      assumeTrue("skipped: this device shows no on-screen keyboard", waitForKeyboard(editor, up = true, millis = 5000))
      SystemClock.sleep(600)
      accept(editor, loop)
      SystemClock.sleep(300)
      onMain {
        val bar = editor.snippetBar!!
        val root = editor.rootView
        val keyboard = ViewCompat.getRootWindowInsets(editor)!!.getInsets(WindowInsetsCompat.Type.ime()).bottom
        assertEquals("Next", chip(editor)?.text?.toString())
        assertEquals((root.height - keyboard).toFloat(), bar.y + bar.height, 1f)
        tap(editor)
        assertEquals("count", picked(editor))
      }
      waitForFrames()
      onMain {
        assertEquals("Done", chip(editor)?.text?.toString())
        tap(editor)
        assertFalse(editor.core.snippets.state.active)
      }
      SystemClock.sleep(400)
      onMain { assertNull(chip(editor)) }
    }
  }

  private fun tap(editor: CodeEditorView) {
    val chip = chip(editor)!!
    val at = IntArray(2)
    chip.getLocationInWindow(at)
    val now = SystemClock.uptimeMillis()
    for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
      val event = MotionEvent.obtain(now, now, action, at[0] + chip.width / 2f, at[1] + chip.height / 2f, 0)
      editor.rootView.dispatchTouchEvent(event)
      event.recycle()
    }
  }
}

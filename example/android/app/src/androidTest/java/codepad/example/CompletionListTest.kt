package codepad.example

import android.os.SystemClock
import android.view.Choreographer
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import me.sectiontn.codepad.core.CompletionConfig
import me.sectiontn.codepad.view.CodeEditorView
import me.sectiontn.codepad.view.CompletionList
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** The suggestion list through the real input connection, key events, focus and scrolling. */
@RunWith(AndroidJUnit4::class)
class CompletionListTest {
  private val lists = ArrayList<CompletionList>()

  // A device no machine has, so its keys count as hardware ones and take their letters from the virtual keyboard's map.
  private val hardware = 1000

  private fun open(s: ActivityScenario<TestActivity>, text: String = "console "): CodeEditorView {
    val editor = s.editor()
    onMain {
      editor.onCompletionsListener = { lists.add(it) }
      editor.setInitialText(text)
      editor.setCompletions(CompletionConfig(enabled = true))
      layout(editor)
      editor.requestFocus()
      editor.core.setSelection(text.length, text.length)
      draw(editor)
      lists.clear()
    }
    return editor
  }

  private fun connect(editor: CodeEditorView): InputConnection = editor.onCreateInputConnection(EditorInfo())!!

  // As a keyboard underlines a word while it composes it, with a frame in the middle of every batch.
  private fun compose(editor: CodeEditorView, keyboard: InputConnection, word: String) {
    for (end in 1..word.length) {
      keyboard.beginBatchEdit()
      keyboard.setComposingText(word.substring(0, end), 1)
      draw(editor)
      keyboard.endBatchEdit()
      draw(editor)
    }
  }

  private fun key(code: Int, action: Int = KeyEvent.ACTION_DOWN, device: Int = hardware): KeyEvent {
    val now = SystemClock.uptimeMillis()
    return KeyEvent(now, now, action, code, 0, 0, device, 0)
  }

  private fun press(editor: CodeEditorView, code: Int, device: Int = hardware) {
    editor.dispatchKeyEvent(key(code, device = device))
    editor.dispatchKeyEvent(key(code, KeyEvent.ACTION_UP, device))
  }

  // Two frames of the window, so one whole frame passes after the call.
  private fun waitForFrames() {
    val passed = CountDownLatch(1)
    onMain {
      Choreographer.getInstance().postFrameCallback {
        Choreographer.getInstance().postFrameCallback { passed.countDown() }
      }
    }
    assertTrue("the window draws", passed.await(3, TimeUnit.SECONDS))
  }

  private fun waitForWindowFocus(editor: CodeEditorView) {
    val deadline = SystemClock.uptimeMillis() + 5000
    while (!onMain { editor.hasWindowFocus() }) {
      assertTrue("the window never got the focus", SystemClock.uptimeMillis() < deadline)
      SystemClock.sleep(20)
    }
  }

  // True as soon as the keyboard is up, or gone for up false. False when that takes longer than millis.
  private fun waitForKeyboard(editor: CodeEditorView, up: Boolean, millis: Long): Boolean {
    val deadline = SystemClock.uptimeMillis() + millis
    while (true) {
      val visible = onMain { ViewCompat.getRootWindowInsets(editor)?.isVisible(WindowInsetsCompat.Type.ime()) } ?: false
      if (visible == up) return true
      if (SystemClock.uptimeMillis() >= deadline) return false
      SystemClock.sleep(50)
    }
  }

  // Puts the editor at the top of a page that scrolls.
  private fun page(s: ActivityScenario<TestActivity>, editor: CodeEditorView): ScrollView {
    var page: ScrollView? = null
    s.onActivity { a ->
      (editor.parent as ViewGroup).removeView(editor)
      val column = LinearLayout(a).apply { orientation = LinearLayout.VERTICAL }
      column.addView(editor, LinearLayout.LayoutParams(600, 400))
      column.addView(View(a), LinearLayout.LayoutParams(600, 6000))
      page = ScrollView(a).apply { addView(column) }
      a.setContentView(page)
    }
    InstrumentationRegistry.getInstrumentation().waitForIdleSync()
    return page!!
  }

  private fun waitForAClosedList() {
    val deadline = SystemClock.uptimeMillis() + 3000
    while (onMain { lists.lastOrNull()?.open } != false) {
      assertTrue("the list never closed", SystemClock.uptimeMillis() < deadline)
      SystemClock.sleep(20)
    }
  }

  @Test
  fun aComposedWordSendsTheListWithThePlaceOfItsStart() {
    launch().use { s ->
      val editor = open(s)
      onMain {
        val start = editor.frame.caret!!
        compose(editor, connect(editor), "con")
        val list = lists.last()
        assertEquals(listOf("console"), list.rows.map { it.label })
        assertEquals(listOf(8, 11, -1), listOf(list.start, list.end, list.selected))
        assertEquals(start.left, list.place.x, 0.1f)
        assertEquals(start.top, list.place.y, 0.1f)
        assertEquals(start.width(), list.place.width, 0.1f)
        assertEquals(start.height(), list.place.height, 0.1f)
        assertEquals("one event per letter from the second on", 2, lists.size)
      }
    }
  }

  @Test
  fun acceptingWhileTheKeyboardComposesPutsTheWordInOnce() {
    launch().use { s ->
      val editor = open(s)
      onMain {
        compose(editor, connect(editor), "con")
        assertTrue(editor.acceptCompletion(0))
        assertEquals("console console", editor.core.document.text())
        assertNull(editor.ime.composing)
        connect(editor).commitText(" ", 1)
        assertEquals("console console ", editor.core.document.text())
        editor.undo()
        editor.undo()
        assertEquals("console con", editor.core.document.text())
        draw(editor)
        assertFalse(lists.last().open)
      }
    }
  }

  @Test
  fun enterAcceptsFromAHardwareKeyboardAndIsANewLineFromTheScreen() {
    launch().use { s ->
      val editor = open(s)
      fun type() {
        onMain {
          editor.setText("console ", false)
          editor.core.setSelection(8, 8)
          draw(editor)
          press(editor, KeyEvent.KEYCODE_C)
          press(editor, KeyEvent.KEYCODE_O)
          draw(editor)
          assertEquals("the first row is highlighted for a key", 0, lists.last().selected)
        }
        // Enter may be meant for the text right after the list opened.
        SystemClock.sleep(100)
      }
      type()
      onMain {
        press(editor, KeyEvent.KEYCODE_ENTER)
        assertEquals("console console", editor.core.document.text())
      }
      type()
      onMain {
        press(editor, KeyEvent.KEYCODE_ENTER, device = -1)
        assertEquals("a virtual device", "console co\n", editor.core.document.text())
      }
      type()
      onMain {
        connect(editor).sendKeyEvent(key(KeyEvent.KEYCODE_ENTER))
        assertEquals("sent by the keyboard app", "console co\n", editor.core.document.text())
      }
    }
  }

  @Test
  fun blurClosesTheListOnceAndShowTakesTheFocusBack() {
    launch().use { s ->
      val editor = open(s)
      val other = onMain {
        View(editor.context).also {
          it.isFocusableInTouchMode = true
          (editor.parent as ViewGroup).addView(it, FrameLayout.LayoutParams(50, 50))
        }
      }
      onMain {
        press(editor, KeyEvent.KEYCODE_C)
        press(editor, KeyEvent.KEYCODE_O)
        draw(editor)
        assertTrue(lists.last().open)
        lists.clear()
        other.requestFocus()
        draw(editor)
        draw(editor)
        assertEquals(listOf(false), lists.map { it.open })
        editor.showCompletions()
        assertTrue(editor.isFocused)
        draw(editor)
        assertTrue(lists.last().open)
      }
    }
  }

  @Test
  fun showLeavesAClosedKeyboardClosed() {
    launch().use { s ->
      val editor = open(s)
      // Android ignores a request for the keyboard from a window without the focus.
      waitForWindowFocus(editor)
      onMain { editor.focus() }
      // Without a keyboard to show, a closed one says nothing.
      assumeTrue("skipped: this device shows no on-screen keyboard", waitForKeyboard(editor, up = true, millis = 5000))
      onMain { editor.blur() }
      assertTrue("the keyboard closes", waitForKeyboard(editor, up = false, millis = 5000))
      onMain {
        editor.showCompletions()
        assertTrue(editor.isFocused)
      }
      assertFalse("the keyboard came up", waitForKeyboard(editor, up = true, millis = 2000))
    }
  }

  @Test
  fun showBringsTheCaretIntoViewSoTheListHasAPlace() {
    launch().use { s ->
      val editor = open(s, List(200) { "line" }.joinToString("\n") + "\nli")
      onMain {
        editor.scrollToLine(0, false)
        draw(editor)
        lists.clear()
        editor.showCompletions()
        draw(editor)
        val place = lists.single().place
        val caret = editor.frame.caret!!
        assertEquals(caret.top, place.y, 0.1f)
        assertEquals(caret.height(), place.height, 0.1f)
        val height = editor.height / editor.resources.displayMetrics.density
        assertTrue("$place in a view $height high", place.height > 0f && place.y >= 0f && place.y < height)
      }
    }
  }

  // The dialog of a React Native Modal closes when Escape comes up, before its views see the key.
  @Test
  fun escapeIsTakenBeforeTheDialogAroundTheEditorSeesIt() {
    launch().use { s ->
      val editor = open(s)
      onMain {
        press(editor, KeyEvent.KEYCODE_C)
        press(editor, KeyEvent.KEYCODE_O)
        draw(editor)
        assertTrue(lists.last().open)
        assertTrue(editor.dispatchKeyEventPreIme(key(KeyEvent.KEYCODE_ESCAPE)))
        assertTrue(editor.dispatchKeyEventPreIme(key(KeyEvent.KEYCODE_ESCAPE, KeyEvent.ACTION_UP)))
        draw(editor)
        assertFalse(lists.last().open)
        assertFalse(editor.dispatchKeyEventPreIme(key(KeyEvent.KEYCODE_ESCAPE)))
        assertFalse(editor.dispatchKeyEventPreIme(key(KeyEvent.KEYCODE_ESCAPE, KeyEvent.ACTION_UP)))
      }
    }
  }

  @Test
  fun scrollingTheWordOutOfViewClosesTheList() {
    launch().use { s ->
      val editor = open(s, List(200) { "line" }.joinToString("\n") + "\nl")
      onMain {
        draw(editor)
        press(editor, KeyEvent.KEYCODE_I)
        draw(editor)
        assertTrue(lists.last().open)
        editor.scrollToLine(198, false)
        draw(editor)
        assertTrue("the last line still shows", lists.last().open)
        editor.scrollToLine(0, false)
        draw(editor)
        assertFalse(lists.last().open)
      }
    }
  }

  // The page moves the editor without a frame of its own.
  @Test
  fun aPageThatScrollsTheEditorOutOfViewClosesTheList() {
    launch().use { s ->
      val editor = open(s)
      val page = page(s, editor)
      onMain {
        editor.requestFocus()
        press(editor, KeyEvent.KEYCODE_C)
        press(editor, KeyEvent.KEYCODE_O)
        draw(editor)
        assertTrue(lists.last().open)
        page.scrollTo(0, 2000)
      }
      waitForAClosedList()
    }
  }

  // The window tells of a scroll before it draws, when the line of the letter has no layout.
  @Test
  fun aScrollInTheFrameOfALetterKeepsTheList() {
    launch().use { s ->
      val editor = open(s)
      val page = page(s, editor)
      onMain { editor.requestFocus() }
      waitForFrames()
      onMain {
        press(editor, KeyEvent.KEYCODE_C)
        press(editor, KeyEvent.KEYCODE_O)
        page.scrollBy(0, 5)
      }
      waitForFrames()
      onMain { assertEquals("a typed letter", listOf(true), lists.map { it.open }) }
      // An edit of the app asks for no reveal, so nothing but the layout tells where the caret is.
      onMain {
        editor.core.replace(0, 0, "x ")
        page.scrollBy(0, 5)
      }
      waitForFrames()
      onMain { assertTrue("an edit of the app", lists.last().open) }
      // The caret is out of view until the draw reveals it.
      onMain {
        val text = List(200) { "line" }.joinToString("\n") + "\nli"
        editor.setText(text, false)
        editor.core.setSelection(text.length, text.length)
      }
      waitForFrames()
      onMain {
        lists.clear()
        editor.showCompletions()
        page.scrollBy(0, 5)
      }
      waitForFrames()
      onMain { assertEquals("opened by hand", listOf(true), lists.map { it.open }) }
    }
  }

  @Test
  fun aDroppedEditorCallsNobody() {
    launch().use { s ->
      val editor = open(s)
      val requests = ArrayList<Any?>()
      onMain {
        editor.onCompletionRequestListener = { request, _ -> requests.add(request) }
        editor.setCompletions(CompletionConfig(enabled = true, provider = true))
        press(editor, KeyEvent.KEYCODE_C)
        press(editor, KeyEvent.KEYCODE_O)
        draw(editor)
        (editor.parent as ViewGroup).removeView(editor)
        editor.close()
        lists.clear()
        requests.clear()
        editor.answerCompletions(1, IntArray(0), "", false)
        editor.showCompletions()
        assertFalse(editor.acceptCompletion(-1))
      }
      SystemClock.sleep(300)
      onMain { assertEquals(0 to 0, lists.size to requests.size) }
    }
  }
}

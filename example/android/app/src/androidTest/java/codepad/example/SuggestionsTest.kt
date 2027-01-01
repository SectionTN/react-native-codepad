package codepad.example

import android.app.Dialog
import android.os.SystemClock
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.FrameLayout
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import me.sectiontn.codepad.core.CompletionConfig
import me.sectiontn.codepad.core.CompletionDisplay
import me.sectiontn.codepad.core.CompletionLabels
import me.sectiontn.codepad.view.CodeEditorView
import me.sectiontn.codepad.view.Keyboard
import me.sectiontn.codepad.view.KindBadge
import me.sectiontn.codepad.view.PopupColors
import me.sectiontn.codepad.view.ThemeColors
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** The suggestion list the editor draws, in real windows with real frames. */
@RunWith(AndroidJUnit4::class)
class SuggestionsTest {
  private val colors = PopupColors(
    background = 0xFFF6F6F6.toInt(), foreground = 0xFF1F2328.toInt(), selectedForeground = 0xFF1F2328.toInt(),
    detail = 0xFF6A727A.toInt(), selectedDetail = 0xFF595F67.toInt(), border = 0xFFD8D8D9.toInt(), selected = 0xFFC7DAF0.toInt(),
    match = 0xFF8250DF.toInt(), selectedMatch = 0xFF8250DF.toInt(), badges = listOf(KindBadge("", 0xFF6A727A.toInt(), 0xFF6A727A.toInt(), 0)),
  )
  private val theme = with(ThemeColors.default) {
    ThemeColors(
      background, foreground, gutterBackground, gutterForeground, gutterActiveForeground, activeLine, selection, cursor,
      matchingBracket, searchMatch, searchMatchActive, emptyMap(), colors,
    )
  }
  private val words = "console\ncontext\ncontinue\n"

  private fun prepare(editor: CodeEditorView, display: CompletionDisplay, below: String = "") {
    editor.setTheme(theme)
    editor.setInitialText(words + below)
    val labels = CompletionLabels("Loading", "Nothing", List(100) { "${it + 1} words" }, List(11) { "" })
    editor.setCompletions(CompletionConfig(enabled = true, display = display, labels = labels))
    editor.requestFocus()
    editor.core.setSelection(words.length, words.length)
  }

  private fun open(s: ActivityScenario<TestActivity>, display: CompletionDisplay = CompletionDisplay.Popup): CodeEditorView {
    val editor = s.editor()
    waitForWindowFocus(editor)
    onMain { prepare(editor, display) }
    waitForFrames()
    return editor
  }

  private fun typed(editor: CodeEditorView) {
    onMain {
      press(editor, KeyEvent.KEYCODE_C)
      press(editor, KeyEvent.KEYCODE_O)
    }
    waitForFrames()
    onMain { assertTrue("the list shows", shows(editor)) }
  }

  private fun shows(editor: CodeEditorView) = editor.suggestionList?.visibility == View.VISIBLE

  private fun find(view: View, name: String): View? {
    if (view.contentDescription?.toString() == name) return view
    if (view is ViewGroup) for (i in 0 until view.childCount) find(view.getChildAt(i), name)?.let { return it }
    return null
  }

  private fun box(view: View): IntArray {
    val at = IntArray(2)
    view.getLocationInWindow(at)
    return intArrayOf(at[0], at[1], at[0] + view.width, at[1] + view.height)
  }

  private fun tap(editor: CodeEditorView, x: Float, y: Float) {
    val now = SystemClock.uptimeMillis()
    for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
      val event = MotionEvent.obtain(now, now, action, x, y, 0)
      editor.rootView.dispatchTouchEvent(event)
      event.recycle()
    }
  }

  private fun waitUntil(what: String, test: () -> Boolean) {
    val deadline = SystemClock.uptimeMillis() + 3000
    while (!onMain(test)) {
      assertTrue(what, SystemClock.uptimeMillis() < deadline)
      SystemClock.sleep(20)
    }
  }

  // Counted in the draw of the editor, which comes after the list was laid out.
  @Test
  fun theLetterAndItsListAreInOneFrame() {
    launch().use { s ->
      val editor = open(s)
      onMain { press(editor, KeyEvent.KEYCODE_C) }
      waitForFrames()
      var drawn: Boolean? = null
      onMain {
        press(editor, KeyEvent.KEYCODE_O)
        editor.viewTreeObserver.addOnDrawListener { if (drawn == null) drawn = shows(editor) && editor.suggestionList!!.height > 0 }
      }
      waitForFrames()
      assertEquals(true, drawn)
      onMain { assertFalse("the window has nothing left to lay out", editor.rootView.isLayoutRequested) }
    }
  }

  @Test
  fun anEditorOfThreeLinesGetsAListOutsideOfItsBox() {
    launch().use { s ->
      val editor = open(s)
      onMain { editor.layoutParams = FrameLayout.LayoutParams(600, 200) }
      waitForFrames()
      typed(editor)
      onMain {
        val list = editor.suggestionList!!
        assertSame(editor.rootView, list.parent)
        assertTrue("${box(list)[3]} under ${box(editor)[3]}", box(list)[3] > box(editor)[3])
      }
    }
  }

  // The on-screen keyboard at rest. A device that shows none skips the test.
  private fun showKeyboard(editor: CodeEditorView) {
    onMain { editor.focus() }
    assumeTrue("skipped: this device shows no on-screen keyboard", waitForKeyboard(editor, up = true, millis = 5000))
    SystemClock.sleep(600)
  }

  private fun typedOnTheScreen(editor: CodeEditorView) {
    onMain {
      val keyboard = editor.onCreateInputConnection(EditorInfo())!!
      keyboard.commitText("c", 1)
      keyboard.commitText("o", 1)
    }
    waitForFrames()
    onMain { assertTrue("the list shows", shows(editor)) }
  }

  @Test
  fun aTapTakesTheRowTheKeyboardStaysAndASecondTapMovesNoCaret() = secondTap(apart = 0)

  // Further from the first than what stays over its place, and still a double tap for the editor.
  @Test
  fun aSecondTapFurtherAwayMovesNoCaretEither() = secondTap(apart = 40)

  private fun secondTap(apart: Int) {
    launch().use { s ->
      val editor = s.editor()
      waitForWindowFocus(editor)
      // Text under the popup, where a tap that gets through moves the caret.
      val below = "\nline".repeat(30)
      onMain {
        editor.layoutParams = FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, 900)
        prepare(editor, CompletionDisplay.Popup, below)
      }
      showKeyboard(editor)
      typedOnTheScreen(editor)
      var x = 0f
      var y = 0f
      onMain {
        val row = box(find(editor.suggestionList!!, "context")!!)
        x = (row[0] + row[2]) / 2f
        y = (row[1] + row[3]) / 2f
        assertTrue("$y is over the text, which ends at ${box(editor)[3]}", y < box(editor)[3])
        tap(editor, x, y)
        assertEquals("${words}context$below", editor.core.document.text())
        x += apart * editor.resources.displayMetrics.density
      }
      // As long after it as the second half of a person's double tap. The popup is gone from the screen by then.
      SystemClock.sleep(150)
      val caret = onMain { editor.core.selection }
      onMain {
        tap(editor, x, y)
        assertEquals(caret, editor.core.selection)
        assertTrue(editor.isFocused)
      }
      assertFalse("the keyboard closed", waitForKeyboard(editor, up = false, millis = 1000))
      onMain {
        tap(editor, x, y)
        assertNotEquals("the same tap without a list is for the text", caret, editor.core.selection)
      }
    }
  }

  // Shows the list over the keyboard of the device, then closes that keyboard.
  private fun overTheKeyboard(mode: Int, wrap: (CodeEditorView) -> View = { it }, check: (editor: CodeEditorView, keyboard: Int) -> Unit) {
    launch().use { s ->
      val editor = s.editor()
      waitForWindowFocus(editor)
      s.onActivity { a ->
        WindowCompat.setDecorFitsSystemWindows(a.window, false)
        a.window.setSoftInputMode(mode)
        (editor.parent as ViewGroup).removeView(editor)
        a.setContentView(wrap(editor))
        prepare(editor, CompletionDisplay.Auto)
      }
      showKeyboard(editor)
      typedOnTheScreen(editor)
      onMain { check(editor, ViewCompat.getRootWindowInsets(editor)!!.getInsets(WindowInsetsCompat.Type.ime()).bottom) }
      s.onActivity { WindowCompat.getInsetsController(it.window, editor).hide(WindowInsetsCompat.Type.ime()) }
      waitUntil("the list outlives the keyboard") { !shows(editor) }
      onMain { assertTrue("closed by the keyboard and not by a blur", editor.isFocused) }
    }
  }

  private fun assertStripOnTheKeyboard(editor: CodeEditorView, keyboard: Int) {
    val list = box(editor.suggestionList!!)
    assertEquals("a strip is as wide as the window", listOf(0, editor.rootView.width), listOf(list[0], list[2]))
    assertEquals(editor.rootView.height - keyboard, list[3])
  }

  @Test
  fun edgeToEdgeTheStripStandsOnTheRealKeyboard() =
    overTheKeyboard(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE, check = ::assertStripOnTheKeyboard)

  // As the content root of a window that is not edge to edge does it.
  @Test
  fun aParentThatTakesTheInsetsAndStopsTheirAnimationsLeavesTheStripOnTheRealKeyboard() {
    val wrap = { editor: CodeEditorView ->
      FrameLayout(editor.context).apply {
        addView(editor, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, 900))
        ViewCompat.setOnApplyWindowInsetsListener(this) { _, _ -> WindowInsetsCompat.CONSUMED }
        ViewCompat.setWindowInsetsAnimationCallback(
          this,
          object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_STOP) {
            override fun onProgress(insets: WindowInsetsCompat, running: List<WindowInsetsAnimationCompat>) = insets
          },
        )
      }
    }
    overTheKeyboard(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE, wrap, ::assertStripOnTheKeyboard)
  }

  @Test
  fun aWindowThatPansForTheRealKeyboardGetsAPopup() = overTheKeyboard(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_PAN) { editor, _ ->
    assertTrue(editor.suggestionList!!.width < editor.rootView.width)
  }

  @Test
  fun theStripStandsOnTheKeyboardAndTheAppsBar() {
    launch().use { s ->
      val editor = open(s, CompletionDisplay.Auto)
      onMain {
        editor.setKeyboardOffset(20f)
        val height = editor.rootView.height
        val taken = height / 2
        editor.applyKeyboardTop(height - taken, Keyboard(now = taken, rest = taken, shown = true))
      }
      typed(editor)
      val offset = Math.round(20 * editor.resources.displayMetrics.density)
      onMain {
        val height = editor.rootView.height
        assertEquals(height - height / 2 - offset, box(editor.suggestionList!!)[3])
        // The keyboard slides down under a finger, and no frame passes.
        editor.applyKeyboardTop(height - height / 3, Keyboard(now = height / 3, rest = height / 2, shown = true))
        assertEquals(height - height / 3 - offset, box(editor.suggestionList!!)[3])
        editor.applyKeyboardTop(Int.MAX_VALUE, Keyboard())
      }
      waitUntil("the strip stays without its keyboard") { !shows(editor) }
    }
  }

  // React Native lays a view out alone, and no layout of the window follows.
  @Test
  fun theLastLineEndsOnTheStripAfterReactResizesTheEditor() {
    launch().use { s ->
      val editor = open(s, CompletionDisplay.Strip)
      onMain {
        val density = editor.resources.displayMetrics.density
        val half = editor.rootView.height / 2
        val taken = editor.rootView.height - half
        val text = List(60) { "line $it" }.joinToString("\n")
        editor.setInitialText(text)
        editor.core.setSelection(text.length, text.length)
        editor.setAvoidKeyboard(true)
        editor.applyKeyboardTop(half, Keyboard(now = taken, rest = taken, shown = true))
        for (change in listOf(0, -100, 100)) {
          editor.layout(editor.left, editor.top, editor.right, editor.bottom + change)
          editor.scrollToLine(59, false)
          draw(editor)
          assertEquals("$change px", half - 42 * density, box(editor)[1] + editor.frame.caret!!.bottom * density, 1f)
        }
      }
    }
  }

  @Test
  fun aListInADialogIsInTheWindowOfTheDialog() {
    launch().use { s ->
      val outside = s.editor()
      waitForWindowFocus(outside)
      lateinit var editor: CodeEditorView
      lateinit var dialog: Dialog
      s.onActivity { a ->
        editor = CodeEditorView(a)
        dialog = Dialog(a).apply {
          setContentView(editor, ViewGroup.LayoutParams(600, 400))
          show()
        }
      }
      waitForWindowFocus(editor)
      onMain { prepare(editor, CompletionDisplay.Popup) }
      waitForFrames()
      typed(editor)
      onMain {
        assertSame(dialog.window!!.decorView, editor.suggestionList!!.parent)
        // Back closes the list first, and the dialog after it.
        assertTrue(editor.dispatchKeyEventPreIme(key(KeyEvent.KEYCODE_BACK)))
        assertTrue(editor.dispatchKeyEventPreIme(key(KeyEvent.KEYCODE_BACK, KeyEvent.ACTION_UP)))
      }
      waitUntil("the list stays after Back") { !shows(editor) }
      onMain {
        assertTrue(dialog.isShowing)
        assertFalse(editor.dispatchKeyEventPreIme(key(KeyEvent.KEYCODE_BACK)))
        dialog.dismiss()
      }
    }
  }

  // An app on the new Back gets a callback and no key. TestActivity is one.
  @Test
  fun theBackOfTheSystemClosesTheListAndNotTheScreen() {
    launch().use { s ->
      val editor = open(s)
      typed(editor)
      InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
      waitUntil("the list stays after Back") { !shows(editor) }
      s.onActivity { assertFalse("Back left the screen", it.isFinishing) }
      onMain { assertTrue(editor.isFocused) }
    }
  }

  @Test
  fun anEditorThatLeavesTakesItsListAlong() {
    launch().use { s ->
      val editor = open(s)
      val root = onMain { editor.rootView as ViewGroup }
      val before = onMain { root.childCount }
      typed(editor)
      onMain {
        assertEquals(before + 1, root.childCount)
        (editor.parent as ViewGroup).removeView(editor)
      }
      waitForFrames()
      onMain { assertEquals(before, root.childCount) }
    }
  }

  // The system walks the window's views while it takes them down, with an open list among them.
  @Test
  fun aWindowThatClosesWithAnOpenListDoesNotCrash() {
    launch().use { s ->
      val editor = open(s)
      typed(editor)
      s.recreate()
      onMain { assertFalse(editor.isAttachedToWindow) }
    }
  }

  @Test
  fun aPageMovesTheListWithItsWord() {
    launch().use { s ->
      val editor = s.editor()
      waitForWindowFocus(editor)
      val page = page(s, editor)
      onMain { prepare(editor, CompletionDisplay.Popup) }
      waitForFrames()
      typed(editor)
      val before = onMain { box(editor.suggestionList!!)[1] }
      onMain { page.scrollBy(0, 30) }
      waitForFrames()
      onMain { assertEquals(before - 30, box(editor.suggestionList!!)[1]) }
      onMain { page.scrollTo(0, 3000) }
      waitUntil("the list stays without its word") { !shows(editor) }
    }
  }

  @Test
  fun anotherEditorThatTakesTheFocusClosesTheList() {
    launch().use { s ->
      val first = open(s)
      typed(first)
      lateinit var second: CodeEditorView
      s.onActivity { a ->
        second = CodeEditorView(a)
        (first.parent as ViewGroup).addView(second, FrameLayout.LayoutParams(600, 400))
        prepare(second, CompletionDisplay.Popup)
      }
      waitForFrames()
      typed(second)
      waitUntil("two lists show") { !shows(first) }
      onMain { assertTrue(shows(second)) }
    }
  }

  @Test
  fun anEditorWhoseAppDrawsTheListAddsNothing() {
    launch().use { s ->
      val editor = open(s, CompletionDisplay.App)
      val before = onMain { (editor.rootView as ViewGroup).childCount }
      onMain {
        press(editor, KeyEvent.KEYCODE_C)
        press(editor, KeyEvent.KEYCODE_O)
      }
      waitForFrames()
      onMain {
        assertNull(editor.suggestionList)
        assertEquals(before, (editor.rootView as ViewGroup).childCount)
      }
    }
  }
}

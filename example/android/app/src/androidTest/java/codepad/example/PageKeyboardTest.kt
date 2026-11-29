package codepad.example

import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.platform.app.InstrumentationRegistry
import me.sectiontn.codepad.view.CodeEditorView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** A page-mode editor under avoidKeyboard in a ScrollView, with keyboard tops injected through the tracker's path. */
@RunWith(AndroidJUnit4::class)
class PageKeyboardTest {
  private val text = List(60) { "line $it" }.joinToString("\n")

  // The editor 600 px wide and 3200 px tall between spacers of above and below px, in a ScrollView.
  private fun page(s: ActivityScenario<TestActivity>, above: Int = 0, sideways: Boolean = false, below: Int = 4000): ScrollView {
    var page: ScrollView? = null
    s.onActivity { a ->
      val editor = a.editor
      (editor.parent as ViewGroup).removeView(editor)
      val column = LinearLayout(a).apply { orientation = LinearLayout.VERTICAL }
      if (above > 0) column.addView(View(a), LinearLayout.LayoutParams(600, above))
      if (sideways) {
        column.addView(HorizontalScrollView(a).apply {
            isFillViewport = true
            addView(editor, FrameLayout.LayoutParams(600, 3200))
          })
      } else {
        column.addView(editor, LinearLayout.LayoutParams(600, 3200))
      }
      if (below > 0) column.addView(View(a), LinearLayout.LayoutParams(600, below))
      page = ScrollView(a).apply { addView(column) }
      a.setContentView(page)
      editor.setScrollEnabled(false)
      editor.setAvoidKeyboard(true)
      editor.setInitialText(text)
    }
    InstrumentationRegistry.getInstrumentation().waitForIdleSync()
    return page!!
  }

  private fun imeShown(view: View): Boolean =
    ViewCompat.getRootWindowInsets(view)?.isVisible(WindowInsetsCompat.Type.ime()) == true

  private fun windowTop(view: View): Int = IntArray(2).also { view.getLocationInWindow(it) }[1]

  private fun density(editor: CodeEditorView): Float = editor.resources.displayMetrics.density

  // The caret row's window top and bottom in px, from the last published frame.
  private fun caretRow(editor: CodeEditorView): Pair<Float, Float> {
    val caret = editor.frame.caret ?: error("no caret in the frame")
    val top = windowTop(editor)
    return top + caret.top * density(editor) to top + caret.bottom * density(editor)
  }

  // Puts the caret on the line whose row ends about 250 px above the page's bottom, and draws.
  private fun caretLow(page: ScrollView, editor: CodeEditorView) {
    editor.core.setSelection(0, 0)
    draw(editor)
    val (rowTop, rowBottom) = caretRow(editor)
    val line = ((windowTop(page) + page.height - 250 - rowTop) / (rowBottom - rowTop)).toInt()
    editor.core.setSelection(text.indexOf("line $line\n"), text.indexOf("line $line\n"))
    draw(editor)
  }

  @Test
  fun aKeyboardOverTheCaretScrollsThePageUntilTheRowClearsIt() {
    launch().use { s ->
      val page = page(s)
      val editor = s.editor()
      onMain {
        editor.requestFocus()
        caretLow(page, editor)
        val (rowTop, rowBottom) = caretRow(editor)
        val keyboard = (rowBottom - 150).toInt()
        editor.applyKeyboardTop(keyboard)
        val (_, after) = caretRow(editor)
        assertTrue("row ends at $after over a keyboard at $keyboard", after <= keyboard && after > keyboard - (rowBottom - rowTop))
        assertTrue("the page scrolled", page.scrollY > 0)
      }
    }
  }

  @Test
  fun pageModeLeavesTheKeyboardOutOfTheEditorsInset() {
    launch().use { s ->
      val page = page(s)
      val editor = s.editor()
      onMain {
        editor.requestFocus()
        caretLow(page, editor)
        editor.applyKeyboardTop(caretRow(editor).second.toInt() - 150)
        draw(editor)
        assertEquals(0f, editor.frame.scrollY, 0f)
        assertEquals(0, viewportOf(editor).insetBottom)
      }
    }
  }

  @Test
  fun keyboardOffsetKeepsTheRowThatFarAboveTheKeyboard() {
    launch().use { s ->
      val page = page(s)
      val editor = s.editor()
      onMain {
        editor.requestFocus()
        editor.setKeyboardOffset(52f)
        caretLow(page, editor)
        val keyboard = caretRow(editor).second.toInt() - 150
        editor.applyKeyboardTop(keyboard)
        val raised = keyboard - Math.round(52 * density(editor))
        val (_, after) = caretRow(editor)
        assertTrue("row ends at $after over a raised line at $raised", after <= raised)
      }
    }
  }

  @Test
  fun anUnfocusedEditorLeavesThePageAlone() {
    launch().use { s ->
      val page = page(s)
      val editor = s.editor()
      onMain {
        caretLow(page, editor)
        val before = page.scrollY
        editor.applyKeyboardTop(caretRow(editor).second.toInt() - 150)
        assertEquals(before, page.scrollY)
      }
    }
  }

  @Test
  fun aHorizontalScrollerBetweenIsSkipped() {
    launch().use { s ->
      val page = page(s, sideways = true)
      val editor = s.editor()
      onMain {
        editor.requestFocus()
        caretLow(page, editor)
        val keyboard = caretRow(editor).second.toInt() - 150
        editor.applyKeyboardTop(keyboard)
        assertTrue("the page scrolled", page.scrollY > 0)
        assertTrue(caretRow(editor).second <= keyboard)
      }
    }
  }

  @Test
  fun keyboardOffsetCoversAScrollingEditorThatEndsJustAboveTheKeyboard() {
    launch().use { s ->
      val editor = s.editor()
      onMain {
        editor.setAvoidKeyboard(true)
        editor.setInitialText(text)
        editor.setKeyboardOffset(52f)
        editor.requestFocus()
        draw(editor)
        val before = viewportOf(editor).insetBottom
        editor.applyKeyboardTop(windowTop(editor) + editor.height + 20)
        assertEquals(Math.round(52 * density(editor)) - 20, viewportOf(editor).insetBottom - before)
      }
    }
  }

  @Test
  fun theEditorsOwnFocusLeavesThePageWhereItWas() {
    launch().use { s ->
      // A ScrollView scrolls a focused child taller than itself to its top, here 300 px.
      val page = page(s, above = 300)
      val editor = s.editor()
      onMain {
        assertEquals(0, page.scrollY)
        editor.focus()
        val after = page.scrollY
        editor.blur()
        assertEquals(0, after)
      }
      // The keyboard focus() opened is closed before the next test reads the window's insets.
      val end = SystemClock.uptimeMillis() + 3000
      while (SystemClock.uptimeMillis() < end && onMain { imeShown(editor) }) Thread.sleep(50)
    }
  }

  @Test
  fun theScrollerShrinkingWhileTheKeyboardIsUpRevealsAgain() {
    launch().use { s ->
      // The editor ends the page and the page sits at its end, so only room from a smaller scroller lifts the row.
      val page = page(s, below = 0)
      val editor = s.editor()
      val keyboard = onMain {
        editor.requestFocus()
        page.scrollTo(0, (page.getChildAt(0).height - page.height).coerceAtLeast(0))
        caretLow(page, editor)
        val keyboard = caretRow(editor).second.toInt() - 150
        editor.applyKeyboardTop(keyboard)
        assertTrue("the row starts covered", caretRow(editor).second > keyboard)
        page.layoutParams = page.layoutParams.apply { height = page.height - 600 }
        keyboard
      }
      InstrumentationRegistry.getInstrumentation().waitForIdleSync()
      onMain { assertTrue("row ends at ${caretRow(editor).second} over $keyboard", caretRow(editor).second <= keyboard) }
    }
  }

  @Test
  fun aLayoutThatLeavesTheScrollerAloneKeepsAPageScrolledByHand() {
    launch().use { s ->
      val page = page(s)
      val editor = s.editor()
      val scrolled = onMain {
        editor.requestFocus()
        caretLow(page, editor)
        editor.applyKeyboardTop(caretRow(editor).second.toInt() - 150)
        page.scrollBy(0, -100)
        // A sibling grows by a pixel: the window lays out, the scroller keeps its size.
        val spacer = (page.getChildAt(0) as ViewGroup).getChildAt(1)
        spacer.layoutParams = spacer.layoutParams.apply { height += 1 }
        page.scrollY
      }
      InstrumentationRegistry.getInstrumentation().waitForIdleSync()
      onMain { assertEquals(scrolled, page.scrollY) }
    }
  }
}

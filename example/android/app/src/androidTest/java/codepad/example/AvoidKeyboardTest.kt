package codepad.example

import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AvoidKeyboardTest {
  @Test
  fun trackerFollowsThePropAndTheAttachment() {
    launch().use { s ->
      val editor = s.editor()
      onMain {
        assertFalse(editor.isAvoidingKeyboard)
        editor.setAvoidKeyboard(true)
        assertTrue(editor.isAvoidingKeyboard)
        val parent = editor.parent as ViewGroup
        parent.removeView(editor)
        assertFalse(editor.isAvoidingKeyboard)
        parent.addView(editor, FrameLayout.LayoutParams(600, 400))
        assertTrue(editor.isAvoidingKeyboard)
        editor.setAvoidKeyboard(false)
        assertFalse(editor.isAvoidingKeyboard)
      }
    }
  }

  // React Native lays the editor out alone when a bar under it opens or closes, and no layout of the window follows.
  @Test
  fun theLastLineEndsOnTheKeyboardAfterAResize() {
    launch().use { s ->
      val editor = s.editor()
      onMain {
        editor.setAvoidKeyboard(true)
        editor.setInitialText(List(50) { "line $it" }.joinToString("\n"))
        layout(editor)
        draw(editor)
        val top = IntArray(2).also { editor.getLocationInWindow(it) }[1] + editor.height - 200
        editor.applyKeyboardTop(top)
        fun end(): Float {
          editor.scrollToLine(49, false)
          draw(editor)
          val line = editor.frame.contentHeight - editor.frame.scrollY
          return IntArray(2).also { editor.getLocationInWindow(it) }[1] + line * editor.resources.displayMetrics.density
        }
        assertEquals(top.toFloat(), end(), 2f)
        editor.layout(editor.left, editor.top, editor.right, editor.bottom - 100)
        assertEquals("a bar opens under it", top.toFloat(), end(), 2f)
        editor.layout(editor.left, editor.top, editor.right, editor.bottom + 100)
        assertEquals("and closes", top.toFloat(), end(), 2f)
      }
    }
  }

  @Test
  fun keyboardInsetExtendsTheScrollRangeAndLeavesTheContentSizeAlone() {
    launch().use { s ->
      val editor = s.editor()
      onMain {
        val sizes = ArrayList<Float>()
        editor.onContentSizeListener = { _, h -> sizes.add(h) }
        editor.setAvoidKeyboard(true)
        val text = List(50) { "line $it" }.joinToString("\n")
        editor.setInitialText(text)
        // The window may give the editor focus, and then an inset change reveals the caret: keep it on line 49.
        editor.core.setSelection(text.length, text.length)
        layout(editor)
        draw(editor)
        editor.scrollToLine(49, false)
        draw(editor)
        val before = editor.frame.scrollY
        val density = editor.resources.displayMetrics.density
        val bottom = IntArray(2).also { editor.getLocationInWindow(it) }[1] + editor.height
        editor.applyKeyboardTop(bottom - 300)
        editor.scrollToLine(49, false)
        draw(editor)
        assertEquals(300 / density, editor.frame.scrollY - before, 1f)
        assertEquals("content size excludes the keyboard inset", 1, sizes.size)
        editor.applyKeyboardTop(Int.MAX_VALUE)
        editor.scrollToLine(49, false)
        draw(editor)
        assertEquals(before, editor.frame.scrollY, 1f)
      }
    }
  }
}

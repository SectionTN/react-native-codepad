package codepad.example

import android.content.ClipboardManager
import android.os.SystemClock
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import me.sectiontn.codepad.core.Selection
import me.sectiontn.codepad.view.ThemeColors
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class HardwareKeysTest {
  private val ctrl = KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON
  private val shift = KeyEvent.META_SHIFT_ON or KeyEvent.META_SHIFT_LEFT_ON

  private fun key(view: View, code: Int, meta: Int = 0) {
    val now = SystemClock.uptimeMillis()
    view.dispatchKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_DOWN, code, 0, meta))
    view.dispatchKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_UP, code, 0, meta))
  }

  // A mouse click or a hardware key leaves touch mode, and a view focused there gets Android's focus overlay.
  @Test
  fun focusOutsideTouchModeKeepsTheBackground() {
    val instrumentation = InstrumentationRegistry.getInstrumentation()
    instrumentation.setInTouchMode(false)
    try {
      launch().use { s ->
        val editor = s.editor()
        onMain {
          editor.setLineNumbers(false)
          editor.setInitialText("a")
          layout(editor)
          editor.requestFocus()
          assertTrue("focused out of touch mode", editor.isFocused && !editor.isInTouchMode)
          val pixel = draw(editor).getPixel(editor.width - 20, editor.height - 20)
          assertEquals("background", Integer.toHexString(ThemeColors.default.background), Integer.toHexString(pixel))
        }
      }
    } finally {
      instrumentation.setInTouchMode(true)
    }
  }

  @Test
  fun keysMoveEditAndUndo() {
    launch().use { s ->
      val editor = s.editor()
      onMain {
        editor.setInitialText("ab cd")
        key(editor, KeyEvent.KEYCODE_DPAD_RIGHT, shift)
        assertEquals(Selection(0, 1), editor.core.selection)
        key(editor, KeyEvent.KEYCODE_MOVE_END, ctrl)
        assertEquals(Selection(5, 5), editor.core.selection)
        key(editor, KeyEvent.KEYCODE_DEL)
        assertEquals("ab c", editor.core.document.text())
        key(editor, KeyEvent.KEYCODE_Z, ctrl)
        assertEquals("ab cd", editor.core.document.text())
        key(editor, KeyEvent.KEYCODE_Z, ctrl or shift)
        assertEquals("ab c", editor.core.document.text())
        key(editor, KeyEvent.KEYCODE_A, ctrl)
        assertEquals(Selection(0, 4), editor.core.selection)
        key(editor, KeyEvent.KEYCODE_X)
        assertEquals("x", editor.core.document.text())
        key(editor, KeyEvent.KEYCODE_ENTER)
        assertEquals("x\n", editor.core.document.text())
        // An editing key ends an open composition before it runs.
        val ic = editor.onCreateInputConnection(EditorInfo()) ?: error("no connection")
        ic.setComposingText("zz", 1)
        key(editor, KeyEvent.KEYCODE_DEL)
        assertNull(editor.ime.composing)
        assertEquals("x\nz", editor.core.document.text())
      }
    }
  }

  // An unconsumed key up reaches the activity, where the RN dev client reloads on a double R.
  @Test
  fun typedKeysConsumeTheirKeyUp() {
    launch().use { s ->
      val editor = s.editor()
      onMain {
        editor.setInitialText("")
        val now = SystemClock.uptimeMillis()
        assertTrue(editor.dispatchKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_R, 0, 0)))
        assertTrue(editor.dispatchKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_UP, KeyEvent.KEYCODE_R, 0, 0)))
        assertEquals("r", editor.core.document.text())
        assertFalse(editor.dispatchKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_UP, KeyEvent.KEYCODE_F1, 0, 0)))
      }
    }
  }

  @Test
  fun readOnlyIgnoresEditingKeysOnly() {
    launch().use { s ->
      val editor = s.editor()
      onMain {
        editor.setInitialText("ab\ncd")
        layout(editor)
        editor.setReadOnly(true)
        key(editor, KeyEvent.KEYCODE_DEL)
        key(editor, KeyEvent.KEYCODE_Q)
        key(editor, KeyEvent.KEYCODE_ENTER)
        key(editor, KeyEvent.KEYCODE_TAB)
        assertEquals("ab\ncd", editor.core.document.text())
        key(editor, KeyEvent.KEYCODE_DPAD_RIGHT)
        assertEquals(Selection(1, 1), editor.core.selection)
        key(editor, KeyEvent.KEYCODE_DPAD_DOWN)
        assertEquals("a vertical move still runs", Selection(4, 4), editor.core.selection)
        key(editor, KeyEvent.KEYCODE_A, ctrl)
        assertEquals(Selection(0, 5), editor.core.selection)
        key(editor, KeyEvent.KEYCODE_C, ctrl)
        val clip = editor.context.getSystemService(ClipboardManager::class.java)?.primaryClip
        assertEquals("copy still runs", "ab\ncd", clip?.getItemAt(0)?.text?.toString())
      }
    }
  }
}

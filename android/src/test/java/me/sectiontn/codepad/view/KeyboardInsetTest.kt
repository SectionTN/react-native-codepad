package me.sectiontn.codepad.view

import android.view.WindowManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class KeyboardInsetTest {
  @Test
  fun theKeyboardTopIsTheWindowLessTheImeAndOutOfReachWithNone() {
    assertEquals(Int.MAX_VALUE, KeyboardInset.keyboardTop(windowHeight = 2000, imeBottom = 0))
    assertEquals(1200, KeyboardInset.keyboardTop(2000, 800))
  }

  @Test
  fun overlapIsTheViewBandUnderTheKeyboardTop() {
    assertEquals(0, KeyboardInset.overlap(viewBottomInWindow = 1000, keyboardTop = Int.MAX_VALUE))
    assertEquals(0, KeyboardInset.overlap(1000, 1100))
    assertEquals(300, KeyboardInset.overlap(1500, 1200))
    assertEquals(800, KeyboardInset.overlap(2000, 1200))
  }

  @Test
  fun adjustPanIsLeftToTheWindow() {
    assertFalse(KeyboardInset.applies(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_PAN))
    assertFalse(
      KeyboardInset.applies(
        WindowManager.LayoutParams.SOFT_INPUT_ADJUST_PAN or WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE,
      ),
    )
    assertTrue(KeyboardInset.applies(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE))
    assertTrue(
      KeyboardInset.applies(
        WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING or WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE,
      ),
    )
    assertTrue(KeyboardInset.applies(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_UNSPECIFIED))
  }
}

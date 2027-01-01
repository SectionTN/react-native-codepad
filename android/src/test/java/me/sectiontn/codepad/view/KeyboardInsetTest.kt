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
  fun aKeyboardCountsAsDockedOnlyWithRoomForItsKeysAboveTheNavigationBar() {
    fun docked(rest: Int, pans: Boolean = false) = KeyboardInset.docked(Keyboard(rest = rest, shown = true, pans = pans), bar = 48, density = 2f)
    assertTrue("a phone's keyboard", docked(700))
    assertFalse("one that floats takes nothing", docked(0))
    assertFalse("a bar for a hardware keyboard", docked(48 + 96))
    assertFalse("exactly 120 above the bar", docked(48 + 240))
    assertTrue("a pixel more", docked(48 + 241))
    assertFalse("the window moves by itself", docked(700, pans = true))
    assertTrue("its keys are there", KeyboardInset.hasKeys(Keyboard(rest = 700, shown = true, pans = true), bar = 48, density = 2f))
    assertFalse(KeyboardInset.hasKeys(Keyboard(shown = true), bar = 48, density = 2f))
  }

  // The text over a strip would jump by 42 in one frame of the keyboard.
  @Test
  fun theRoomOfAStripGrowsWithTheKeyboardAndIsWholeOnceItIsDocked() {
    fun room(now: Int, pans: Boolean = false) = KeyboardInset.roomOnKeyboard(Keyboard(now = now, pans = pans), bar = 48, strip = 84, density = 2f)
    assertEquals(listOf(0, 0, 0, 1, 84, 84), listOf(0, 144, 204, 205, 288, 700).map { room(it) })
    assertEquals(0, room(700, pans = true))
  }

  @Test
  fun theCaretStaysOverTheAppsBarAndTheStrip() {
    fun limit(top: Int, strip: Int, floor: Int) = KeyboardInset.caretLimit(top, offset = 100, strip = strip, floor = floor)
    assertEquals("nothing in the way", Int.MAX_VALUE, limit(Int.MAX_VALUE, strip = 0, floor = 1952))
    assertEquals("a keyboard with the app's bar", 1200, limit(1300, strip = 0, floor = 1300))
    assertEquals("a strip on both", 1116, limit(1300, strip = 84, floor = 1300))
    assertEquals("a strip over the navigation bar", 1768, limit(Int.MAX_VALUE, strip = 84, floor = 1952))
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

package me.sectiontn.codepad.view

import androidx.core.graphics.Insets
import org.junit.Assert.assertEquals
import org.junit.Test

class SuggestionLayoutTest {
  private val bars = Insets.of(0, 60, 0, 48)

  private fun free(keyboard: Keyboard = Keyboard(), offset: Int = 0, pan: Int = 0, bars: Insets = this.bars) =
    SuggestionLayout.freeArea(width = 1000, height = 2000, bars = bars, keyboard = keyboard, offset = offset, pan = pan)

  @Test
  fun theListStaysOffTheSystemBarsTheCutoutAndTheKeyboard() {
    assertEquals(SuggestionArea(0, 60, 1000, 1952), free())
    assertEquals("a phone on its side", SuggestionArea(90, 0, 940, 2000), free(bars = Insets.of(90, 0, 60, 0)))
    assertEquals("the keyboard covers the navigation bar", 1300, free(Keyboard(now = 700)).bottom)
    assertEquals("the app's bar on the keyboard", 1200, free(Keyboard(now = 700), offset = 100).bottom)
    assertEquals("a bar lower than the navigation bar", 1952, free(Keyboard(now = 20)).bottom)
  }

  // The root keeps its place while adjustPan draws it higher.
  @Test
  fun withAMovedWindowTheListStaysInWhatOneSees() {
    assertEquals(SuggestionArea(0, 460, 1000, 1700), free(Keyboard(now = 700, pans = true), pan = 400))
  }

  @Test
  fun theStripGoesDownWithTheKeyboardAndIsGoneWithIt() {
    fun left(now: Int) = SuggestionLayout.shareLeft(Keyboard(now = now), bar = 48, from = 848)
    assertEquals(listOf(1f, 0.5f, 0f, 0f), listOf(848, 448, 48, 0).map { left(it) })
    assertEquals("a keyboard that was gone already", 0f, SuggestionLayout.shareLeft(Keyboard(now = 48), 48, 48))
  }

  @Test
  fun theHighlightGlidesToTheNextRowAndJumpsAroundTheEnds() {
    assertEquals(true, SuggestionLayout.glides(from = 3, to = 4, count = 9))
    assertEquals(false, SuggestionLayout.glides(from = 8, to = 0, count = 9))
    assertEquals(false, SuggestionLayout.glides(from = 0, to = 8, count = 9))
    assertEquals("the two rows are next to each other", true, SuggestionLayout.glides(from = 1, to = 0, count = 2))
    assertEquals("there was none", false, SuggestionLayout.glides(from = -1, to = 0, count = 9))
  }
}

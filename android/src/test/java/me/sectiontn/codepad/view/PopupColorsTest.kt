package me.sectiontn.codepad.view

import me.sectiontn.codepad.core.CompletionKind
import org.junit.Assert.assertEquals
import org.junit.Test

class PopupColorsTest {
  private fun popup(vararg letters: String) = PopupColors(
    background = 0, foreground = 0, selectedForeground = 0, detail = 0, selectedDetail = 0, border = 0, selected = 0,
    match = 0, selectedMatch = 0, badges = letters.map { KindBadge.of(it, "#112233", "#445566", "#11223329") },
  )

  @Test
  fun aBundleWithFewerKindsGivesTheOthersItsLastBadge() {
    val old = popup("f", "m", "")
    assertEquals("m", old.badge(CompletionKind.Method).letter)
    assertEquals("", old.badge(CompletionKind.Keyword).letter)
  }

  @Test
  fun aSquareThatIsNoColorIsClearInsteadOfHidingTheRow() {
    assertEquals(KindBadge("f", 0xFF112233.toInt(), 0xFF445566.toInt(), 0x29112233), KindBadge.of("f", "#112233", "#445566", "#11223329"))
    assertEquals(0, KindBadge.of("f", "#112233", "#445566", "none").fill)
  }
}

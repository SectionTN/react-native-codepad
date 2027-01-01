package me.sectiontn.codepad.view

import me.sectiontn.codepad.core.CompletionKind
import me.sectiontn.codepad.core.CompletionLabels
import me.sectiontn.codepad.core.CompletionRow
import me.sectiontn.codepad.core.CompletionSource
import org.junit.Assert.assertEquals
import org.junit.Test

class SuggestionStyleTest {
  private fun style(font: Float, scale: Float = 1f, touch: Boolean = false, density: Float = 1f) = SuggestionStyle.of(font, scale, touch, density)

  @Test
  fun aRowIsAsHighAsAFingerNeedsAndGrowsWithTheLabel() {
    fun heights(font: Float, scale: Float = 1f) = listOf(false, true).map { style(font, scale, it).rowHeight }
    assertEquals(listOf(28, 40), heights(14f))
    assertEquals("a big font", listOf(36, 40), heights(28f))
    assertEquals("a big font for a person with large text", listOf(47, 47), heights(28f, 2f))
    assertEquals("whole pixels", 74, style(14f, density = 2.625f).rowHeight)
  }

  @Test
  fun aChipIsHigherOnlyWhereItsLabelWouldBeCut() {
    fun heights(font: Float, scale: Float) = style(font, scale).let { it.chipHeight to it.stripHeight }
    assertEquals(32 to 42, heights(14f, 1f))
    assertEquals(32 to 42, heights(28f, 1f))
    assertEquals(43 to 53, heights(28f, 2f))
  }

  @Test
  fun aLabelStaysReadableInATinyEditorFontAndGrowsWithTheTextSizeOfTheSystem() {
    fun sizes(font: Float, scale: Float = 1f) = style(font, scale, density = 2f).let { listOf(it.labelSize, it.smallSize) }
    assertEquals(listOf(24f, 20f), sizes(6f))
    assertEquals(listOf(28f, 24f), sizes(14f))
    assertEquals(listOf(40f, 36f), sizes(40f))
    assertEquals("large text", listOf(56f, 52f), sizes(28f, 2f))
    assertEquals("the editor did not grow", listOf(28f, 24f), sizes(14f, 2f))
    assertEquals("more than twice", listOf(80f, 76f), sizes(60f, 3f))
    assertEquals("small text", listOf(24f, 20f), sizes(14f, 0.5f))
    assertEquals(listOf(20, 26), listOf(12f, 20f).map { style(it).badge })
  }

  @Test
  fun aScreenReaderHearsTheLabelTheKindAndTheDetail() {
    val labels = CompletionLabels(kinds = CompletionKind.entries.map { if (it == CompletionKind.Text) "" else it.name.lowercase() })
    fun name(kind: CompletionKind, detail: String) =
      SuggestionText.name(CompletionRow(1, CompletionSource.Provider, kind, 0, "retry", detail, emptyList()), labels)
    assertEquals("retry, function, net.js", name(CompletionKind.Function, "net.js"))
    assertEquals("retry, keyword", name(CompletionKind.Keyword, ""))
    assertEquals("retry", name(CompletionKind.Text, ""))
  }
}

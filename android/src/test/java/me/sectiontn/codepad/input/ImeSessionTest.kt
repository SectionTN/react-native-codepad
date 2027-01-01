package me.sectiontn.codepad.input

import me.sectiontn.codepad.core.Change
import me.sectiontn.codepad.core.EditorCore
import me.sectiontn.codepad.core.Range
import me.sectiontn.codepad.core.Selection
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ImeSessionTest {
  private fun session(text: String = "", caret: Int = text.length): Pair<EditorCore, ImeSession> {
    val core = EditorCore(text)
    core.setSelection(caret, caret)
    return core to ImeSession(core)
  }

  // A typed letter beside one like it fits in two places. The copies of a placeholder need the one at the caret.
  @Test
  fun aLetterBesideOneLikeItGoesBehindItWithoutASnippet() {
    val (core, ime) = session("ball")
    ime.setComposingRegion(0, 4)
    ime.setSelection(3, 3)
    val changes = ArrayList<Change>()
    core.onChange = { c, _ -> changes.add(c) }
    ime.setComposingText("balll", 1)
    assertEquals(listOf(4), changes.map { it.start })
  }

  @Test
  fun sessionEditsAreMinimalDiffs() {
    val (core, ime) = session()
    val changes = ArrayList<Change>()
    core.onChange = { c, _ -> changes.add(c) }
    ime.setComposingText("h", 1)
    ime.setComposingText("he", 1)
    ime.setComposingText("hel", 1)
    assertEquals("hel", core.document.text())
    assertEquals(Range(0, 3), ime.composing)
    assertEquals(listOf("h", "e", "l"), changes.map { it.inserted })
    assertEquals(Selection(3, 3), core.selection)
    changes.clear()
    ime.setComposingText("heL", 1)
    assertEquals(1, changes.size)
    assertEquals(2, changes[0].start)
    assertEquals("l", changes[0].removed)
    assertEquals("L", changes[0].inserted)
    ime.setComposingText("heL", 1)
    assertEquals(1, changes.size)
    val (core2, ime2) = session("helo.", 4)
    val diffs = ArrayList<Change>()
    core2.onChange = { c, _ -> diffs.add(c) }
    assertTrue(ime2.replaceText(0, 4, "hello ", 1))
    assertEquals("hello .", core2.document.text())
    assertEquals(Selection(6, 6), core2.selection)
    assertEquals(listOf("lo "), diffs.map { it.inserted })
  }

  @Test
  fun composingNeverSplitsASurrogatePair() {
    val (core, ime) = session()
    val smile = String(Character.toChars(0x1F600))
    val wink = String(Character.toChars(0x1F609))
    ime.setComposingText(smile, 1)
    val changes = ArrayList<Change>()
    core.onChange = { c, _ -> changes.add(c) }
    ime.setComposingText(wink, 1)
    assertEquals(smile, changes[0].removed)
    assertEquals(wink, changes[0].inserted)
    assertEquals(wink, core.document.text())
  }

  @Test
  fun commitEndsTheCompositionAsOneUndoStep() {
    val (core, ime) = session("x ", 2)
    ime.setComposingText("h", 1)
    ime.setComposingText("he", 1)
    ime.commitText("hey", 1)
    assertEquals("x hey", core.document.text())
    assertNull(ime.composing)
    assertEquals(Selection(5, 5), core.selection)
    assertTrue(core.undo())
    assertEquals("x ", core.document.text())
    assertEquals(Selection(2, 2), core.selection)
    assertFalse(core.canUndo)
  }

  @Test
  fun caretPositionRule() {
    val (core, ime) = session("abcd", 2)
    ime.commitText("XY", 0)
    assertEquals("abXYcd", core.document.text())
    assertEquals(Selection(2, 2), core.selection)
    ime.setComposingText("Q", -1)
    assertEquals("abQXYcd", core.document.text())
    assertEquals(Selection(1, 1), core.selection)
    ime.setComposingText("QQ", 2)
    assertEquals("abQQXYcd", core.document.text())
    assertEquals(Selection(5, 5), core.selection)
  }

  @Test
  fun composingRegionMarksExistingText() {
    val (core, ime) = session("hello world", 3)
    ime.setComposingRegion(0, 5)
    assertEquals(Range(0, 5), ime.composing)
    assertEquals(Selection(3, 3), core.selection)
    ime.setComposingText("help", 1)
    assertEquals("help world", core.document.text())
    assertEquals(Selection(4, 4), core.selection)
    ime.setComposingRegion(9, 2)
    assertEquals(Range(2, 9), ime.composing)
    ime.setComposingRegion(4, 4)
    assertNull(ime.composing)
  }

  @Test
  fun applyingIsSetDuringSessionEdits() {
    val (core, ime) = session()
    var seen = false
    core.onChange = { _, _ -> seen = ime.applying }
    ime.commitText("a", 1)
    assertTrue(seen)
    assertFalse(ime.applying)
  }

  @Test
  fun deleteSurroundingTextSkipsTheComposingText() {
    val (core, ime) = session("abcdef", 3)
    ime.setComposingRegion(2, 4)
    assertTrue(ime.deleteSurroundingText(1, 1))
    assertEquals("acdf", core.document.text())
    assertEquals(Range(1, 3), ime.composing)
    assertEquals(Selection(2, 2), core.selection)
  }

  @Test
  fun deletesClampToTheDocumentAsOneUndoStep() {
    val (core, ime) = session("abcdef", 3)
    ime.deleteSurroundingText(10, 10)
    assertEquals("", core.document.text())
    assertTrue(core.undo())
    assertEquals("abcdef", core.document.text())
    assertFalse(core.canUndo)
  }

  @Test
  fun singleBackspaceDeletesAnEmptyPairAndCoalesces() {
    val (core, ime) = session()
    ime.commitText("(", 1)
    ime.deleteSurroundingText(1, 0)
    assertEquals("", core.document.text())
    ime.commitText("a", 1)
    ime.commitText("b", 1)
    ime.commitText("c", 1)
    ime.deleteSurroundingText(1, 0)
    ime.deleteSurroundingText(1, 0)
    assertEquals("a", core.document.text())
    assertTrue(core.undo())
    assertEquals("abc", core.document.text())
  }

  @Test
  fun deleteInCodePointsWalksSurrogatePairs() {
    val smile = String(Character.toChars(0x1F600))
    val (core, ime) = session("a" + smile + "b", 3)
    assertTrue(ime.deleteSurroundingTextInCodePoints(1, 1))
    assertEquals("a", core.document.text())
    assertEquals(Selection(1, 1), core.selection)
  }

  @Test
  fun textWindows() {
    val (core, ime) = session("hello world", 5)
    assertEquals("llo", ime.textBeforeCursor(3))
    assertEquals(" wo", ime.textAfterCursor(3))
    assertEquals("hello", ime.textBeforeCursor(100))
    assertNull(ime.selectedText())
    core.setSelection(2, 7)
    assertEquals("llo w", ime.selectedText())
    assertEquals(ImeSession.Window("ello worl", 1, 6, 1), ime.window(1, 3))
    assertEquals(ImeSession.Window("hello world", 2, 7, 0), ime.window(50, 50))
  }

  @Test
  fun batchDepthNests() {
    val (_, ime) = session()
    assertTrue(ime.beginBatchEdit())
    ime.beginBatchEdit()
    assertTrue(ime.endBatchEdit())
    assertFalse(ime.endBatchEdit())
    assertFalse(ime.endBatchEdit())
    assertEquals(0, ime.batchDepth)
  }

  @Test
  fun externalChangesMapOrDropTheComposition() {
    val (core, ime) = session("xx", 2)
    ime.setComposingText("ab", 1)
    assertFalse(ime.onExternalChange(core.replace(0, 1, "YY")))
    assertEquals(Range(3, 5), ime.composing)
    assertFalse(ime.onExternalChange(core.replace(5, 5, "z")))
    assertEquals(Range(3, 5), ime.composing)
    assertTrue(ime.onExternalChange(core.replace(4, 4, "!")))
    assertNull(ime.composing)
    assertFalse(ime.onExternalChange(core.replace(0, 0, "q")))
  }

  // A keyboard that deletes the letters it composes still composes at that place.
  @Test
  fun anEmptiedCompositionStaysBehindAnEditAtItsPlace() {
    fun after(edit: (EditorCore) -> Change): String {
      val (core, ime) = session("x = ")
      ime.setComposingText("k", 1)
      ime.setComposingText("", 1)
      assertFalse(ime.onExternalChange(edit(core)))
      ime.setComposingText("か", 1)
      return core.document.text()
    }
    assertEquals("x = (か", after { it.replace(4, 4, "(") })
    assertEquals("y = か", after { it.replace(0, 1, "y") })
    val (core, ime) = session("x = abc", 4)
    ime.setComposingText("k", 1)
    ime.setComposingText("", 1)
    assertFalse(ime.onExternalChange(core.replace(4, 7, "")))
    ime.setComposingText("か", 1)
    assertEquals("the text behind it went away", "x = か", core.document.text())
  }

  // The keyboard takes both halves for its own letter, and its next places count from the text with them.
  @Test
  fun aPairAroundASelectionMovesNoPlaceOfTheKeyboard() {
    val (core, ime) = session("one two", 0)
    core.setSelection(0, 3)
    ime.commitText("(", 1)
    assertEquals("(one) two", core.document.text())
    ime.setSelection(6, 9)
    assertEquals(Selection(6, 9), core.selection)
  }

  @Test
  fun aLetterWithACaretOfItsOwnJoinsTheOneBeforeInTheHistory() {
    val (core, ime) = session()
    ime.commitText("a", 1)
    ime.commitText("b", 2)
    ime.commitText("c", 1)
    assertEquals("abc", core.document.text())
    assertTrue(core.undo())
    assertEquals("", core.document.text())
  }

  @Test
  fun selectionFromTheImeClampsAndKeepsComposing() {
    val (core, ime) = session("abc", 0)
    ime.setComposingRegion(0, 3)
    assertTrue(ime.setSelection(9, 1))
    assertEquals(Selection(3, 1), core.selection)
    assertEquals(Range(0, 3), ime.composing)
    ime.beginBatchEdit()
    ime.reset()
    assertNull(ime.composing)
    assertEquals(0, ime.batchDepth)
  }

  @Test
  fun replaceTextEndsTheCompositionAndFollowsTheCommitCaretRule() {
    val (core, ime) = session()
    ime.setComposingText("wrold", 1)
    assertTrue(ime.replaceText(0, 5, "world ", 0))
    assertEquals("world ", core.document.text())
    assertNull(ime.composing)
    assertEquals(Selection(0, 0), core.selection)
    val (core2, ime2) = session("abcd", 4)
    assertTrue(ime2.replaceText(2, 99, "x", 1))
    assertEquals("abx", core2.document.text())
    assertEquals(Selection(3, 3), core2.selection)
  }
}

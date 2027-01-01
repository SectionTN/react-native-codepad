package me.sectiontn.codepad.core

import me.sectiontn.codepad.input.acceptSnippet
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

// A listener throw must never cross the native frames that called it: it surfaces from the core call once the core
// returned, the edit is complete, and the core keeps working.
class EditorCoreCallbackTest {
  @Test
  fun aThrowingChangeListenerSurfacesAfterTheCallAndSkipsItsLaterCallbacks() {
    val core = EditorCore("ab")
    val selections = ArrayList<Selection>()
    core.onSelectionChange = { selections.add(it) }
    core.onChange = { _, _ -> throw IllegalStateException("change") }
    // Each typed unit reports its selection, then its change.
    val thrown = assertThrows(IllegalStateException::class.java) { core.typeText("xy") }
    assertEquals("change", thrown.message)
    assertEquals("xyab", core.document.text())
    assertEquals(Selection(2, 2), core.selection)
    assertEquals(listOf(Selection(1, 1)), selections)
    core.onChange = null
    core.typeText("z")
    assertEquals("xyzab", core.document.text())
    assertEquals(listOf(Selection(1, 1), Selection(3, 3)), selections)
    core.close()
  }

  @Test
  fun aThrowingSelectionListenerSurfacesAfterTheMove() {
    val core = EditorCore("ab")
    core.onSelectionChange = { throw IllegalArgumentException("selection") }
    val thrown = assertThrows(IllegalArgumentException::class.java) { core.setSelection(1, 1) }
    assertEquals("selection", thrown.message)
    assertEquals(Selection(1, 1), core.selection)
    core.onSelectionChange = null
    core.move(TextMovement.Unit.Char, forward = true, extend = false)
    assertEquals(Selection(2, 2), core.selection)
    core.close()
  }

  // An accept outside the wrapper of the edits would keep the throw for the next edit to throw.
  @Test
  fun aThrowingChangeListenerSurfacesFromAnAcceptedSuggestion() {
    val core = EditorCore()
    core.completions.configure(CompletionConfig(enabled = true, provider = true))
    core.typeText("co")
    val request = core.completions.sync(0L, CompletionFlags.TYPED).request
    // One item with a label of 7 units and nothing else.
    core.completions.answer(request, intArrayOf(7, -1, -1, -1, -1, 0, 0, -1, -1, 0), "console", incomplete = false)
    core.onChange = { _, _ -> throw IllegalStateException("change") }
    val thrown = assertThrows(IllegalStateException::class.java) { core.completions.accept() }
    assertEquals("change", thrown.message)
    assertEquals("console", core.document.text())
    core.close()
  }

  // The caret leaves the stop, its waiting copies go in, and the listener of the first one moves the caret too.
  @Test
  fun aMoveInTheMiddleOfAMoveLeavesTheOuterOneItsPlace() {
    val core = EditorCore(" tail")
    core.completions.configure(CompletionConfig(enabled = true, builtIn = false, provider = true))
    val request = core.completions.show(0L, 0).request
    val text = "\${1:x} \$1 \$1"
    core.completions.answer(request, intArrayOf(1, text.length, -1, 0, -1, 0, 1, -1, -1, 0), "x$text", incomplete = false)
    core.completions.accept()
    core.setSelection(5, 5)
    core.undo.beginGroup()
    core.inputReplace(5, 5, "jk")
    assertEquals("x x xjk tail", core.document.text())
    var moves = 0
    core.onChange = { _, _ -> if (moves++ == 0) core.setSelection(0, 0) }
    core.setSelection(core.document.length, core.document.length)
    assertEquals("xjk xjk xjk tail", core.document.text())
    assertEquals(core.document.length, core.selection.head)
    core.undo.endGroup()
    core.close()
  }

  // A text sent for each change would be half changed, and one key with 100 copies would send the whole file 101 times.
  @Test
  fun theTextIsToldOnceForEachCallWithAllOfItsChangesInIt() {
    val core = EditorCore("")
    core.acceptSnippet("f(\${1:a}, \$1, \$1)")
    val texts = ArrayList<String>()
    core.onTextChange = { texts.add(core.document.text()) }
    core.typeText("x")
    assertEquals(listOf("f(x, x, x)"), texts)
    core.setSelection(0, 0)
    assertEquals("a move changes none", 1, texts.size)
    // The edit of a listener belongs to the call it was made in.
    core.onChange = { change, _ -> if (change.inserted == "y") core.replace(0, 0, "!") }
    core.replace(0, 0, "y")
    assertEquals(listOf("!yf(x, x, x)"), texts.drop(1))
    core.onChange = { _, _ -> throw IllegalStateException("change") }
    assertThrows(IllegalStateException::class.java) { core.replace(0, 1, "") }
    core.onChange = null
    core.typeText("z")
    assertEquals(core.document.text(), texts.last())
    core.close()
  }

  @Test
  fun aChangeIsKnownWhileItIsToldAndNotKeptAfter() {
    val core = EditorCore("one")
    var made: SidedChange? = null
    core.onChange = { _, _ -> made = core.made }
    core.setText("two", keepHistory = false)
    assertEquals("one", made?.change?.removed)
    assertNull(core.made)
    core.close()
  }

  // The view counts each call of the app as one edit, also one from a listener in the middle of another.
  @Test
  fun aCallThatAListenerMakesTellsNoHalfChangedText() {
    val core = EditorCore("")
    core.acceptSnippet("f(\${1:a}, \$1, \$1)")
    val texts = ArrayList<String>()
    core.onTextChange = { texts.add(core.document.text()) }
    core.onChange = { _, _ -> core.asOneEdit { core.document.length } }
    core.typeText("x")
    assertEquals(listOf("f(x, x, x)"), texts)
    core.close()
  }

  // The copies of a linked stop in front of the caret are written when the keyboard's group ends.
  @Test
  fun aThrowingChangeListenerSurfacesFromTheEndOfAGroup() {
    val core = EditorCore()
    core.completions.configure(CompletionConfig(enabled = true, provider = true))
    val request = core.completions.show(0L, 0).request
    // A label of 1 unit, an insert of 9 and an empty filter, read as a snippet.
    core.completions.answer(request, intArrayOf(1, 9, -1, 0, -1, 0, 1, -1, -1, 0), "x\${1:i} \$1", incomplete = false)
    core.completions.accept()
    core.setSelection(3, 3)
    core.undo.beginGroup()
    core.inputReplace(3, 3, "j")
    assertEquals("i ij", core.document.text())
    core.onChange = { _, _ -> throw IllegalStateException("change") }
    val thrown = assertThrows(IllegalStateException::class.java) { core.undo.endGroup() }
    assertEquals("change", thrown.message)
    assertEquals("ij ij", core.document.text())
    val changes = ArrayList<Change>()
    core.onChange = { change, _ -> changes.add(change) }
    core.typeText("k")
    assertEquals(2, changes.size)
    core.close()
  }

  // "x\nco" with a suggestion that puts console over co and A over the x, and what the listener does to the first change.
  private fun accept(listen: (EditorCore) -> Unit): EditorCore {
    val core = EditorCore("x\nc")
    core.completions.configure(CompletionConfig(enabled = true, provider = true))
    core.setSelection(3, 3)
    core.typeText("o")
    val request = core.completions.sync(0L, CompletionFlags.TYPED).request
    core.completions.answer(request, intArrayOf(7, -1, -1, -1, -1, 0, 0, -1, -1, 1, 0, 1, 1), "consoleA", incomplete = false)
    // Something of its own to undo for a listener that does.
    core.replace(1, 1, "y")
    var first = true
    core.onChange = { _, _ ->
      if (first) {
        first = false
        listen(core)
      }
    }
    assertEquals(true, core.completions.accept())
    return core
  }

  // The edits of one accept that were still to do kept offsets from before the listener's edit.
  @Test
  fun anEditFromAChangeListenerMovesTheRestOfAnAccept() {
    val core = accept { it.replace(0, 0, "Q\n") }
    assertEquals("Q\nAy\nconsole", core.document.text())
    assertEquals(Selection(12, 12), core.selection)
    core.undo()
    assertEquals("xy\nco", core.document.text())
    core.close()
  }

  @Test
  fun anExtraEditGoesWhenAChangeListenerTookItsText() {
    val core = accept { it.replace(0, 1, "zz") }
    assertEquals("zzy\nconsole", core.document.text())
    core.close()
  }

  @Test
  fun theRestOfAnAcceptGoesWhenAChangeListenerReplacesTheText() {
    val core = accept { it.setText("new") }
    assertEquals("new", core.document.text())
    core.close()
  }

  @Test
  fun theRestOfAnAcceptGoesWhenAChangeListenerUndoes() {
    val core = accept { it.undo() }
    assertEquals("x\nconsole", core.document.text())
    core.close()
  }

  // A provider can reply once the editor is gone.
  @Test
  fun anAnswerAfterCloseIsRefused() {
    val core = EditorCore("")
    core.close()
    assertEquals(false, core.completions.answer(1, IntArray(0), "", incomplete = false))
  }

  // A listener that edits again must not change what the outer edit returns.
  @Test
  fun aNestedEditInAListenerLeavesTheOuterChange() {
    val core = EditorCore("abc")
    var nested = false
    core.onChange = { _, _ ->
      if (!nested) {
        nested = true
        core.replace(2, 3, "Z")
      }
    }
    val change = core.replace(0, 1, "X")
    assertEquals(0, change.start)
    assertEquals("X", change.inserted)
    assertEquals("XbZ", core.document.text())
    core.close()
  }

  // The core reports the selection before the change, so a selection listener that types runs inside the outer edit.
  @Test
  fun anEditFromASelectionListenerLeavesTheOuterChange() {
    val core = EditorCore("abc")
    core.setSelection(3, 3)
    var nested = false
    core.onSelectionChange = {
      if (!nested) {
        nested = true
        core.typeText("Q")
      }
    }
    val change = core.replace(0, 1, "XY")
    assertEquals(0, change.start)
    assertEquals("XY", change.inserted)
    core.close()
  }
}

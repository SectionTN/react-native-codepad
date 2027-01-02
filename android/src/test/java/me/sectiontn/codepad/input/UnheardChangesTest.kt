package me.sectiontn.codepad.input

import me.sectiontn.codepad.core.Change
import me.sectiontn.codepad.core.SidedChange
import org.junit.Assert.assertEquals
import org.junit.Test

class UnheardChangesTest {
  private fun unheard(vararg changes: Pair<Change, Boolean>) =
    UnheardChanges().also { all -> changes.forEach { (change, beforeCaret) -> all.add(SidedChange(change, beforeCaret)) } }

  private fun put(start: Int, text: String) = Change(start, "", text, 0)

  private fun take(start: Int, length: Int) = Change(start, "x".repeat(length), "", 0)

  @Test
  fun aPlaceRightAtAChangeIsOnTheSideOfTheCaret() {
    assertEquals(listOf(3, 9), listOf(3, 4).map { unheard(put(4, "hello") to true).offset(it) })
    assertEquals(listOf(4, 10), listOf(4, 5).map { unheard(put(4, "hello") to false).offset(it) })
    assertEquals("inside of what went away", listOf(4, 4, 4, 5), listOf(4, 5, 7, 8).map { unheard(take(4, 3) to false).offset(it) })
  }

  @Test
  fun theKeyboardsOwnEditMovesOnlyWhatIsBehindIt() {
    val copies = unheard(put(10, "hello") to false)
    copies.typed(put(2, "ab"))
    assertEquals(listOf(11, 12, 18), listOf(11, 12, 13).map { copies.offset(it) })
    copies.typed(put(17, "cd"))
    assertEquals(listOf(12, 18), listOf(12, 13).map { copies.offset(it) })
    copies.typed(take(0, 4))
    assertEquals(listOf(8, 14), listOf(8, 9).map { copies.offset(it) })
  }

  // A long Backspace can reach into the copy next to the stop.
  @Test
  fun anEditThatTakesAPartOfAChangeAlongKeepsThePlacesBehindBoth() {
    val front = unheard(put(10, "hello") to true)
    front.typed(take(8, 4))
    assertEquals("12 in the text before", 13, front.offset(10))
    val back = unheard(put(10, "hello") to true)
    back.typed(take(13, 5))
    assertEquals("14 before", 14, back.offset(11))
    val around = unheard(Change(10, "four", "x", 0) to true)
    around.typed(take(9, 3))
    assertEquals("16 before", 10, around.offset(10))
  }
}

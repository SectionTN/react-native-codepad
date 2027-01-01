package me.sectiontn.codepad.view

import org.junit.Assert.assertEquals
import org.junit.Test

class SuggestionPressTest {
  private val log = ArrayList<String>()
  private var task: Runnable? = null
  private val press = SuggestionPress(slop = 8f, object : SuggestionPress.Host {
    override fun post(delayMillis: Long, task: Runnable) {
      log.add("in $delayMillis")
      this@SuggestionPressTest.task = task
    }

    override fun cancel(task: Runnable) {
      this@SuggestionPressTest.task = null
    }

    override fun showPressed(id: Int) {
      log.add("show $id")
    }

    override fun accept(id: Int) {
      log.add("take $id")
    }
  })

  private fun finger(pointer: Int = 0, id: Int = 7) = press.down(pointer, id, 50f, 50f, atOnce = false)

  private fun taken() = log.filter { it.startsWith("take") }

  @Test
  fun aTapTakesTheItemThatWasUnderTheFingerWhenItWentDown() {
    finger()
    press.move(0, 53f, 54f)
    press.up(0)
    assertEquals(listOf("in 60", "show -1", "take 7"), log)
    assertEquals("nothing looks pressed later", null, task)
  }

  @Test
  fun aFingerThatRestsLooksPressedAfter60MillisAndAMouseAtOnce() {
    finger()
    task!!.run()
    assertEquals(listOf("in 60", "show 7"), log)
    log.clear()
    press.down(0, 9, 0f, 0f, atOnce = true)
    assertEquals(listOf("show -1", "show 9"), log)
  }

  @Test
  fun aFingerThatScrollsTheListTakesNothing() {
    finger()
    press.move(0, 50f, 59f)
    press.move(0, 50f, 50f)
    press.up(0)
    assertEquals(emptyList<String>(), taken())
    assertEquals(null, task)
  }

  @Test
  fun aSecondFingerNeitherEndsNorTakesOverTheTapOfTheFirst() {
    finger(pointer = 0)
    press.move(1, 400f, 400f)
    press.up(1)
    assertEquals(emptyList<String>(), taken())
    press.up(0)
    assertEquals(listOf("take 7"), taken())
  }

  // The system can lose the end of a touch.
  @Test
  fun aPressThatNeverEndedDoesNotReachTheNextOne() {
    finger(id = 7)
    finger(id = -1)
    press.up(0)
    assertEquals(emptyList<String>(), taken())
    finger(id = 8)
    press.up(0)
    press.up(0)
    assertEquals(listOf("take 8"), taken())
  }
}

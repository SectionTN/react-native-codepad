package me.sectiontn.codepad.view

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RoomHoldTest {
  private var task: Runnable? = null
  private var delay = 0L
  private var released = 0
  private val hold = RoomHold(object : RoomHold.Host {
    override fun post(delayMillis: Long, task: Runnable) {
      this@RoomHoldTest.task = task
      delay = delayMillis
    }

    override fun cancel(task: Runnable) {
      this@RoomHoldTest.task = null
    }

    override fun released() {
      released++
    }
  })

  @Test
  fun theTextMovesOnlyOnceTheFingerIsUp() {
    hold.down()
    assertTrue(hold.holds)
    hold.typed()
    assertTrue("a letter during a press", hold.holds)
    hold.up(finger = true)
    assertEquals(false to 1, hold.holds to released)
  }

  @Test
  fun theSecondPressOfADoubleClickLandsOnTheSameLine() {
    hold.down()
    hold.up(finger = false)
    assertEquals(300L, delay)
    assertTrue(hold.holds)
    hold.down()
    assertEquals("the second press waits for its own end", null, task)
    hold.up(finger = false)
    assertEquals(0, released)
    task!!.run()
    assertEquals(false to 1, hold.holds to released)
  }

  @Test
  fun aLetterEndsTheWaitAtOnce() {
    hold.down()
    hold.up(finger = false)
    hold.typed()
    assertEquals(false to 1, hold.holds to released)
    assertEquals(null, task)
  }

  @Test
  fun aPressWhoseEndGotLostHoldsNothingAfterTheNextOne() {
    hold.down()
    hold.down()
    hold.up(finger = true)
    assertFalse(hold.holds)
    hold.up(finger = true)
    assertEquals(1, released)
  }
}

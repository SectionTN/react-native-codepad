package me.sectiontn.codepad.view

import org.junit.Assert.assertEquals
import org.junit.Test

class KeyboardWatchTest {
  private val none = Int.MAX_VALUE
  private var window = Keyboard()
  private val told = ArrayList<Pair<Int, Keyboard>>()
  private val watch = KeyboardWatch(object : KeyboardWatch.Window {
    override val height = 2000

    override fun keyboard() = window
  }) { top, keyboard -> told.add(top to keyboard) }

  private fun up(ime: Int, pans: Boolean = false) = Keyboard(ime, ime, shown = ime > 0, pans = pans)

  @Test
  fun edgeToEdgeTheKeyboardIsFollowedFrameByFrameAndItsEndIsKnownFirst() {
    watch.starts()
    window = up(800)
    watch.insets(800)
    assertEquals("before its first frame", none to Keyboard(now = 0, rest = 800, shown = true), told.last())
    watch.moves(300)
    assertEquals(1700 to Keyboard(300, 800, true), told.last())
    watch.moves(800)
    watch.ends()
    assertEquals(1200 to up(800), told.last())
    watch.starts()
    window = up(0)
    watch.insets(0)
    assertEquals("it leaves", 1200 to Keyboard(now = 800, rest = 0, shown = false), told.last())
    watch.moves(200)
    assertEquals(1800 to Keyboard(200, 0, false), told.last())
    watch.ends()
    assertEquals(none to up(0), told.last())
  }

  // Its content root takes the insets and stops the animations, so the view hears nothing at all.
  @Test
  fun aWindowThatMakesRoomByItselfIsAskedForItsKeyboard() {
    watch.look()
    told.clear()
    window = up(800)
    watch.check()
    assertEquals("avoidKeyboard has nothing to do there", listOf(none to up(800)), told)
    watch.check()
    assertEquals("the same keyboard is told once", 1, told.size)
    window = up(0)
    watch.check()
    assertEquals(none to up(0), told.last())
  }

  // An editor that comes up over the keyboard reads its top by itself, and hears of nothing after that.
  @Test
  fun aTopThatIsKnownFollowsTheKeyboardWithoutAWordFromTheWindow() {
    window = up(800)
    watch.look()
    assertEquals(1200 to up(800), told.last())
    window = up(500)
    watch.check()
    assertEquals("a lower keyboard", 1500 to up(500), told.last())
    window = up(0)
    watch.check()
    assertEquals("none", none to up(0), told.last())
  }

  @Test
  fun askingInTheMiddleOfAMoveLeavesTheFrameAlone() {
    watch.starts()
    window = up(800)
    watch.insets(800)
    watch.moves(300)
    told.clear()
    watch.check()
    assertEquals(emptyList<Any>(), told)
  }

  @Test
  fun aWindowThatPansHasAKeyboardAndNoTopToAvoid() {
    window = up(800, pans = true)
    watch.insets(800)
    assertEquals(none to up(800, pans = true), told.last())
  }

  @Test
  fun anInsetsPassWithTheSameKeyboardTellsTheSameTop() {
    window = up(800)
    watch.insets(800)
    watch.insets(800)
    assertEquals(listOf(1200 to up(800), 1200 to up(800)), told)
  }
}

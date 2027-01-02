package me.sectiontn.codepad.view

import me.sectiontn.codepad.core.CompletionConfig
import me.sectiontn.codepad.core.CompletionDisplay
import me.sectiontn.codepad.core.CompletionKey
import me.sectiontn.codepad.core.CompletionKind
import me.sectiontn.codepad.core.CompletionLabels
import me.sectiontn.codepad.view.SuggestionController.Phase
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SuggestionControllerTest {
  private val labels = CompletionLabels(
    loading = "Loading", empty = "Nothing", counts = List(100) { "${it + 1} words" },
    kinds = CompletionKind.entries.map { if (it == CompletionKind.Text) "" else it.name },
  )
  private val drawn = CompletionConfig(enabled = true, display = CompletionDisplay.Auto, labels = labels)
  private val provider = drawn.copy(builtIn = false, provider = true)

  private fun colors() = PopupColors(0, 0, 0, 0, 0, 0, 0, 0, 0, listOf(KindBadge("", 0, 0, 0)))

  /** The list on a screen that remembers what it was asked to draw. */
  private inner class Screen(text: String = "console ", config: CompletionConfig = drawn) : SuggestionController.Screen {
    val t = CompletionHarness(text, config).also { it.listens = false }
    val list = t.list
    val controller = SuggestionController(list, this)
    val frames = ArrayList<SuggestionFrame>()
    val said = ArrayList<String>()
    var room = true
    var inView = true
    var closing: (() -> Unit)? = null
    var vanished = 0
    var held = 0

    override var look: SuggestionLook? = SuggestionLook(colors(), config.labels)
    override var stripStands = false
      set(value) {
        field = value
        t.asStrip = value
      }

    override var chipWaits = false

    override fun wordInView() = inView

    override fun show(frame: SuggestionFrame): Boolean {
      if (room) frames.add(frame)
      return room
    }

    override fun stays() {
      held++
    }

    override fun close(done: () -> Unit) {
      closing = done
    }

    override fun vanish() {
      vanished++
    }

    override fun say(text: String) {
      said.add(text)
    }

    override fun post(delayMillis: Long, task: Runnable) = t.post(delayMillis, task)

    override fun cancel(task: Runnable) = t.cancel(task)

    override fun wake() {
      t.framesAsked++
    }

    /** What the next frame of the window draws, null for nothing. */
    fun frame(): SuggestionFrame? {
      frames.clear()
      list.flush()
      controller.draw()
      return frames.singleOrNull()
    }

    fun answered(vararg labels: String) {
      t.pass(100)
      t.answer(*labels)
    }
  }

  @Test
  fun theListShowsInTheFrameOfTheLetterWithoutAListener() {
    val s = Screen()
    s.t.type("c")
    assertNull(s.frame())
    s.t.framesAsked = 0
    s.t.type("o")
    assertTrue("a frame is asked for", s.t.framesAsked > 0)
    val first = s.frame()!!
    assertEquals(listOf(true, true, true), listOf(first.opens, first.enters, first.fresh))
    assertEquals(1 to 0, first.count to first.selected)
    assertEquals(Phase.Open, s.controller.phase)
    s.t.type("n")
    val next = s.frame()!!
    assertEquals("a letter moves nothing in", listOf(false, false, true), listOf(next.opens, next.enters, next.changed))
    assertFalse("the letters that match are others", next.onlyHighlight)
    assertFalse("a frame with nothing new", s.frame()!!.changed)
  }

  @Test
  fun aPopupFadesOutWhenItsWordEndsAndTakesEveryTouchUntilThen() {
    val s = Screen()
    s.t.type("co")
    s.frame()
    s.t.type(" ")
    s.frame()
    assertEquals(Phase.Closing to 0, s.controller.phase to s.vanished)
    s.closing!!()
    assertEquals(Phase.Gone to 1, s.controller.phase to s.vanished)
    assertEquals(0, s.t.posted)
  }

  @Test
  fun aListThatOpensWhileTheLastOneFadesIsNotTakenAwayWithIt() {
    val s = Screen()
    s.t.type("co")
    s.frame()
    s.t.type(" ")
    s.frame()
    val done = s.closing!!
    s.t.type("co")
    assertTrue(s.frame()!!.enters)
    done()
    assertEquals(Phase.Open to 0, s.controller.phase to s.vanished)
  }

  @Test
  fun aStripStays600MillisBetweenTwoWordsAndTheNextListTakesItsPlace() {
    val s = Screen()
    s.stripStands = true
    s.t.type("co")
    assertTrue(s.frame()!!.strip)
    s.t.type(" ")
    s.frame()
    assertEquals(Phase.Staying, s.controller.phase)
    assertEquals("it does not scroll meanwhile", 1, s.held)
    assertEquals("a chip in view is drawn again", "console", s.list.rowAt(0)?.label)
    s.t.pass(599)
    s.t.type("co")
    val next = s.frame()!!
    assertEquals("another list with no motion", true to false, next.opens to next.enters)
    s.t.type(" ")
    s.frame()
    s.t.pass(599)
    assertEquals("the time starts again", Phase.Staying, s.controller.phase)
    s.t.pass(1)
    assertEquals(Phase.Closing, s.controller.phase)
  }

  @Test
  fun theChipOfASnippetTakesThePlaceOfAStripInTheFrameItsListEnds() {
    val ends = mapOf<String, (Screen) -> Unit>("its word ends" to { it.t.type(" ") }, "Escape" to { it.list.key(CompletionKey.Escape) })
    for ((how, end) in ends) {
      val s = Screen()
      s.stripStands = true
      s.chipWaits = true
      s.t.type("co")
      s.frame()
      end(s)
      s.frame()
      assertEquals(how, Phase.Gone to 1, s.controller.phase to s.vanished)
      assertEquals(how, 0, s.held)
    }
    val staying = Screen()
    staying.stripStands = true
    staying.t.type("co")
    staying.frame()
    staying.t.type(" ")
    staying.frame()
    staying.chipWaits = true
    staying.frame()
    assertEquals("one that only stays", Phase.Gone, staying.controller.phase)
    val popup = Screen()
    popup.chipWaits = true
    popup.t.type("co")
    popup.frame()
    popup.t.type(" ")
    popup.frame()
    assertEquals("a popup has a place of its own", Phase.Closing, popup.controller.phase)
  }

  @Test
  fun aStripLeavesAtOnceAfterEscapeOrABlur() {
    for ((name, end) in mapOf<String, (Screen) -> Unit>("Escape" to { it.list.key(CompletionKey.Escape) }, "a blur" to { it.list.blur() })) {
      val s = Screen()
      s.stripStands = true
      s.t.type("co")
      s.frame()
      end(s)
      s.frame()
      assertEquals(name, Phase.Closing, s.controller.phase)
      // The same while it stays after its word.
      val stays = Screen()
      stays.stripStands = true
      stays.t.type("co")
      stays.frame()
      stays.t.type(" ")
      stays.frame()
      assertEquals(name, Phase.Staying, stays.controller.phase)
      stays.list.hide()
      stays.frame()
      assertEquals(name, Phase.Closing, stays.controller.phase)
      assertEquals(name, 0, stays.t.posted)
    }
  }

  @Test
  fun aStripClosesWithTheKeyboardItStandsOnAndAPopupStaysAPopup() {
    val s = Screen()
    s.stripStands = true
    s.t.type("co")
    s.frame()
    s.stripStands = false
    assertNull(s.frame())
    assertFalse(s.list.open)
    assertEquals(Phase.Closing, s.controller.phase)

    val popup = Screen()
    popup.t.type("co")
    popup.frame()
    popup.stripStands = true
    popup.t.type("n")
    assertFalse("the place never changes while it is open", popup.frame()!!.strip)
  }

  // The room over the keyboard is that of the new font at once, and a strip of the old one would cover the caret's line.
  @Test
  fun anotherFontGivesTheOpenListItsSizesAnewAndEndsAStripThatOnlyStays() {
    val s = Screen()
    s.stripStands = true
    s.t.type("co")
    s.frame()
    assertEquals(false, s.frame()?.opens)
    s.controller.fontChanged()
    assertEquals("with no motion", true to false, s.frame()?.let { it.opens to it.enters })
    assertEquals("once", false, s.frame()?.opens)
    s.t.type(" ")
    s.frame()
    assertEquals(Phase.Staying, s.controller.phase)
    s.controller.fontChanged()
    assertEquals(Phase.Closing, s.controller.phase)
    s.t.type("co")
    assertEquals(true, s.frame()?.opens)
    assertEquals("nothing is left of it", false, s.frame()?.opens)
    s.controller.fontChanged()
    s.t.type(" ")
    s.frame()
    assertEquals("both in one frame", Phase.Closing, s.controller.phase)
  }

  @Test
  fun aListWithNoRoomOrWithItsWordOutOfViewClosesSoNoKeyTakesAHiddenRow() {
    for ((name, hide) in mapOf<String, (Screen) -> Unit>("no room" to { it.room = false }, "out of view" to { it.inView = false })) {
      val s = Screen()
      s.t.type("co")
      s.frame()
      hide(s)
      s.frame()
      assertFalse(name, s.list.open)
      assertEquals(name, Phase.Closing, s.controller.phase)
      // One that never came on the screen has nothing to close.
      val never = Screen()
      hide(never)
      never.t.type("co")
      never.frame()
      assertFalse(name, never.list.open)
      assertEquals(name, Phase.Gone to null, never.controller.phase to never.closing)
    }
  }

  @Test
  fun aListOpenedByHandSaysAfter300MillisThatItLoadsThenThatNothingWasFound() {
    val s = Screen("", provider)
    s.list.show()
    assertNull(s.frame())
    s.t.pass(299)
    assertNull(s.frame())
    s.t.framesAsked = 0
    s.t.pass(1)
    assertTrue("a frame is asked for", s.t.framesAsked > 0)
    assertEquals("Loading", s.frame()?.message)
    s.t.answer()
    assertEquals("Nothing", s.frame()?.message)
    s.list.key(CompletionKey.Enter)
    assertNull(s.frame())
    assertEquals(listOf("Loading", "Nothing", ""), s.said)
  }

  @Test
  fun typingNeverSaysThatItLoadsOrThatNothingWasFound() {
    val s = Screen("", provider)
    s.t.type("co")
    s.t.pass(400)
    assertNull(s.frame())
    s.t.answer()
    assertNull(s.frame())
    // A letter after it was asked for by hand, too.
    val asked = Screen("", provider)
    asked.list.show()
    assertNull(asked.frame())
    asked.t.type("x")
    asked.t.pass(400)
    assertTrue(asked.list.open)
    assertNull(asked.frame())
  }

  @Test
  fun theListGoesBackToItsStartForOtherItemsAndNotForMoreOfThem() {
    val s = Screen("", provider.copy(builtIn = true))
    s.t.core.setText("cod cok ")
    s.t.core.setSelection(8, 8)
    s.t.type("co")
    assertEquals(2, s.frame()?.count)
    s.answered("cozy")
    val more = s.frame()!!
    assertEquals("an answer that comes later adds below", listOf(3, false, false), listOf(more.count, more.fresh, more.opens))
    s.t.type("z")
    val fewer = s.frame()!!
    assertEquals(listOf(1, true, false), listOf(fewer.count, fewer.fresh, fewer.opens))
  }

  @Test
  fun anEditOfTheAppInFrontOfTheWordKeepsTheListAndAnotherWordBringsAnother() {
    val s = Screen("console ")
    s.t.type("co")
    s.frame()
    s.t.core.replace(0, 0, "x ")
    assertFalse(s.frame()!!.opens)

    // The word ends and another one begins before the next frame.
    val other = Screen("console dart ")
    other.t.type("co")
    other.frame()
    other.t.type(" da")
    val next = other.frame()!!
    assertEquals("another list, in the place of the last one", true to false, next.opens to next.enters)
  }

  @Test
  fun aStripWhoseKeyboardWentAndAListAskedForInTheSameFrameIsAnotherList() {
    val s = Screen()
    s.stripStands = true
    s.t.type("co")
    assertTrue(s.frame()!!.strip)
    s.stripStands = false
    s.list.hide()
    s.list.show()
    val popup = s.frame()!!
    assertEquals("a popup takes its own sizes", false to true, popup.strip to popup.opens)
    assertEquals("a screen reader hears of the new list", listOf("1 words", "1 words"), s.said)
  }

  @Test
  fun theCountIsSaidAgainAfterTheEditorLeftItsWindow() {
    val s = Screen()
    s.t.type("co")
    s.frame()
    s.controller.stop()
    s.frame()
    assertEquals(listOf("1 words", "1 words"), s.said)
  }

  @Test
  fun aKeyBringsTheHighlightIntoViewAndAMouseLeavesTheListWhereItIs() {
    val s = Screen("", provider)
    s.t.type("co")
    s.answered("coa", "cob", "coc")
    s.frame()
    s.controller.keyMoves()
    s.list.key(CompletionKey.Down)
    val key = s.frame()!!
    assertEquals(listOf(1, true, false), listOf(key.selected, key.follow, key.fresh))
    assertTrue("the rows stay as they are", key.onlyHighlight)
    s.controller.hover(2)
    val mouse = s.frame()!!
    assertEquals(listOf(2, false, true), listOf(mouse.selected, mouse.follow, mouse.changed))
  }

  @Test
  fun theHighlightGoesAroundAllTheRowsOfADrawnListAndPagesByTheOnesThatShow() {
    val s = Screen("", provider)
    s.t.type("co")
    s.answered(*Array(250) { "co%03d".format(it) })
    s.list.key(CompletionKey.Up)
    assertEquals(249, s.list.current.selected)
    s.list.key(CompletionKey.Down)
    assertEquals(0, s.list.current.selected)
    s.list.key(CompletionKey.PageDown, page = 5)
    assertEquals(5, s.list.current.selected)
    s.list.key(CompletionKey.PageUp, page = 3)
    assertEquals(2, s.list.current.selected)
    s.list.key(CompletionKey.PageUp, page = 3)
    assertEquals(0, s.list.current.selected)
    assertEquals(listOf("co000", "co099", "co100", "co249"), listOf(0, 99, 100, 249).map { s.list.rowAt(it)?.label })
    assertNull(s.list.rowAt(250))
  }

  @Test
  fun aStripHasNoHighlight() {
    val s = Screen()
    s.stripStands = true
    s.t.type("co")
    assertEquals(-1, s.frame()?.selected)
    s.controller.hover(0)
    s.list.highlight(0)
    assertEquals(-1, s.frame()?.selected)
  }

  @Test
  fun aTapTakesTheItemOfItsIdThoughALetterTookItsRowAway() {
    val s = Screen("", provider)
    s.t.type("co")
    s.answered("coda", "config")
    val id = s.list.rowAt(1)!!.id
    s.t.type("d")
    assertEquals(1, s.frame()?.count)
    s.t.input(typed = false) { assertTrue(s.list.acceptId(id)) }
    assertEquals("config", s.t.core.document.text())
  }

  @Test
  fun theCountIsSaidOncePerListAndARowWhenAKeyMovesToIt() {
    val s = Screen("", provider)
    s.t.type("co")
    s.answered("coal", "cob", "coc")
    s.frame()
    s.t.type("a")
    s.frame()
    assertEquals("a letter says nothing", listOf("3 words"), s.said)
    s.t.input { s.t.core.backspace() }
    s.frame()
    s.controller.keyMoves()
    s.list.key(CompletionKey.Down)
    s.frame()
    s.controller.hover(2)
    s.frame()
    assertEquals("a mouse says nothing", listOf("3 words", "cob"), s.said)
    s.t.type(" ")
    s.frame()
    assertEquals("", s.said.last())
  }

  @Test
  fun rowsAreHighForAFingerAndLowForKeysAndAMouse() {
    val list = CompletionHarness("console ", drawn).list
    assertTrue("a guess before the first key", list.byTouch)
    list.keyDown(31, onScreen = false)
    assertFalse(list.byTouch)
    list.pointerDown(mouse = false)
    assertTrue(list.byTouch)
    list.keyDown(31, onScreen = false)
    assertFalse("keys after a finger", list.byTouch)
    list.keyUp(31)
    list.fromKeyboardApp()
    assertTrue("the keyboard on the screen", list.byTouch)
    list.pointerDown(mouse = true)
    assertFalse(list.byTouch)
  }

  // Off the window, or with the prop turned off.
  @Test
  fun stoppedItLeavesNoTaskAndNothingOnTheScreen() {
    val s = Screen("", provider)
    s.list.show()
    s.frame()
    s.t.pass(0)
    s.controller.stop()
    assertEquals(0, s.t.posted)
    val strip = Screen()
    strip.stripStands = true
    strip.t.type("co")
    strip.frame()
    strip.t.type(" ")
    strip.frame()
    strip.controller.stop()
    assertEquals(0, strip.t.posted)
    assertEquals(Phase.Gone to 1, strip.controller.phase to strip.vanished)
  }
}

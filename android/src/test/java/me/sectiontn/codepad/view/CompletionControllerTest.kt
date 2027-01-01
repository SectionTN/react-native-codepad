package me.sectiontn.codepad.view

import me.sectiontn.codepad.core.ChangeOrigin
import me.sectiontn.codepad.core.CompletionConfig
import me.sectiontn.codepad.core.CompletionDisplay
import me.sectiontn.codepad.core.CompletionKey
import me.sectiontn.codepad.core.CompletionKeyResult
import me.sectiontn.codepad.core.CompletionRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class CompletionControllerTest {
  private val provider = CompletionConfig(enabled = true, builtIn = false, provider = true)

  private fun labels(list: CompletionList?) = list?.rows?.map { it.label }

  @Test
  fun asksOnce100MillisAfterTheSecondLetterWithTheTextOfThatMoment() {
    val t = CompletionHarness("let ", provider)
    t.type("c")
    t.pass(500)
    assertEquals(0, t.requests.size)
    t.type("o")
    t.pass(99)
    assertEquals(0, t.requests.size)
    t.type("n")
    t.pass(1)
    val (request, textBefore) = t.requests.single()!!
    assertEquals("con", request.word)
    assertEquals(4 to 7, request.range.start to request.range.end)
    assertEquals(CompletionRequest.Reason.Typing, request.reason)
    assertEquals("let con", textBefore)
    t.pass(1000)
    assertEquals(1, t.requests.size)
  }

  @Test
  fun neverAsksForAWordThatEndedWithinThe100Millis() {
    val t = CompletionHarness("", provider)
    t.type("co ")
    t.pass(1000)
    assertEquals(0, t.requests.size)
  }

  @Test
  fun theTextBeforeEndsAtTheCaretInTheMiddleOfAWord() {
    val t = CompletionHarness("let Orders", provider)
    t.core.setSelection(4, 4)
    t.type("fe")
    t.pass(100)
    assertEquals("let fe", t.requests.single()?.second)
  }

  // A task left behind would call into a core that is freed by then.
  @Test
  fun leavesNoTaskBehind() {
    val ends = mapOf<String, (CompletionHarness) -> Unit>(
      "a space" to { it.type(" ") },
      "hide" to { it.list.hide() },
      "a caret elsewhere" to { it.input { it.core.setSelection(0, 0) } },
      "off" to { it.list.configure(CompletionConfig(enabled = false)) },
      "close" to { it.list.close() },
    )
    for ((name, end) in ends) {
      val t = CompletionHarness("let ", provider)
      t.type("co")
      assertEquals(name, 1, t.posted)
      end(t)
      assertEquals(name, 0, t.posted)
    }
    val t = CompletionHarness("", provider)
    t.type("co do")
    assertEquals("a newer request takes the place of the one before", 1, t.posted)
  }

  @Test
  fun aNewWordWaitsItsOwn100Millis() {
    val t = CompletionHarness("", provider)
    t.type("co")
    t.pass(60)
    t.type(" do")
    t.pass(99)
    assertEquals(0, t.requests.size)
    t.pass(1)
    assertEquals("do", t.requests.single()?.first?.word)
  }

  @Test
  fun asksInATaskOfItsOwnAfterATriggerCharacter() {
    val t = CompletionHarness("a\napp", provider.copy(triggerCharacters = "."))
    t.type(".")
    assertEquals(0, t.requests.size)
    t.pass(0)
    val (request, textBefore) = t.requests.single()!!
    assertEquals(CompletionRequest.Reason.Character, request.reason)
    assertEquals("app.", textBefore)
  }

  @Test
  fun saysOnceThatNobodyWaitsAndNeverAfterAnAnswer() {
    val t = CompletionHarness("", provider)
    t.type("co")
    t.pass(100)
    t.type("  ")
    assertEquals(2, t.requests.size)
    assertNull(t.requests[1])
    t.type("co")
    t.pass(100)
    t.answer("count")
    t.type(" ")
    assertEquals(3, t.requests.size)
  }

  @Test
  fun sendsAListOnlyWhenItChangedAndOnceMoreWhenItClosed() {
    val t = CompletionHarness("console ")
    t.type("c")
    assertNull(t.event())
    t.type("o")
    assertTrue(t.framesAsked > 0)
    val list = t.event()!!
    assertTrue(list.open)
    assertEquals(listOf("console"), labels(list))
    assertEquals(listOf(1, 0, 8, 10), listOf(list.total, list.selected, list.start, list.end))
    assertNull(t.event())
    t.type(" ")
    val closed = t.event()!!
    assertFalse(closed.open)
    assertEquals(0, closed.rows.size)
    t.type("x y")
    assertNull(t.event())
  }

  @Test
  fun saysNothingAboutAListThatNeverOpened() {
    val t = CompletionHarness("", provider)
    t.type("co")
    assertNull(t.event())
    t.pass(100)
    t.answer()
    assertNull(t.event())
  }

  @Test
  fun givesThePlaceOfTheStartOfTheWord() {
    val t = CompletionHarness("console ")
    t.type("co")
    assertEquals(CompletionPlace(104f, 10f, 1f, 20f), t.event()?.place)
    t.type("n")
    assertEquals(CompletionPlace(104f, 10f, 1f, 20f), t.event()?.place)
    // A letter and a fraction of a pixel come together.
    t.origin = 40.05f to 9.95f
    t.type("s")
    assertEquals(CompletionPlace(104f, 10f, 1f, 20f), t.event()?.place)
    t.origin = 41f to 10f
    t.type("o")
    assertEquals(CompletionPlace(105f, 10f, 1f, 20f), t.event()?.place)
  }

  @Test
  fun sendsTheSameRowsWhenOnlyThePlaceMovedAndNothingWhenItDidNot() {
    val t = CompletionHarness("console ")
    t.type("co")
    val before = t.event()!!
    t.origin = 40f to -6f
    val after = t.event()!!
    assertSame(before.rows, after.rows)
    assertEquals(before.copy(place = CompletionPlace(104f, -6f, 1f, 20f)), after)
    assertNull(t.event())
    t.origin = 40.04f to -6.04f
    assertNull(t.event())
    // Slow steps add up to a move.
    t.origin = 40.04f to -6.12f
    assertNotNull(t.event())
  }

  @Test
  fun keepsTheLastPlaceWhileTheLineIsNotDrawn() {
    val t = CompletionHarness("console ")
    t.type("co")
    val place = t.event()!!.place
    t.origin = null
    assertNull(t.event())
    t.type("n")
    assertEquals(place, t.event()?.place)
  }

  @Test
  fun readsNoPlaceWithoutAnOpenListAndAListener() {
    val t = CompletionHarness("console ")
    t.type("c")
    t.event()
    t.listens = false
    t.framesAsked = 0
    t.type("o")
    assertNull(t.event())
    assertEquals(0 to 0, t.placesRead to t.framesAsked)
    // One that comes later hears of the open list.
    t.listens = true
    assertEquals(true, t.event()?.open)
    t.type(" ")
    t.event()
    t.placesRead = 0
    assertNull(t.event())
    assertEquals(0, t.placesRead)
  }

  @Test
  fun openedByHandItSaysThatTheProviderWorksThenThatNothingWasFound() {
    val t = CompletionHarness("", provider)
    t.list.show()
    assertEquals(true to true, t.event()?.let { it.open to it.loading })
    t.pass(0)
    t.answer()
    val empty = t.event()!!
    assertEquals(listOf(true, false, 0), listOf(empty.open, empty.loading, empty.total))
    assertEquals(CompletionKeyResult.Pass, t.list.key(CompletionKey.Enter))
    assertEquals(false, t.event()?.open)
  }

  // A tap takes what was on the screen, though a letter came in since.
  @Test
  fun acceptsTheRowOfTheLastEvent() {
    val t = CompletionHarness("", provider)
    t.type("co")
    t.pass(100)
    t.answer("cod", "config", "count")
    assertEquals(listOf("cod", "config", "count"), labels(t.event()))
    t.type("u")
    // The keyboard keeps the word it composes when there is nothing to accept.
    for (outside in listOf(3, -2)) assertFalse(t.list.accept(outside) { error("there is no row $outside") })
    t.input { assertTrue(t.list.accept(1)) }
    assertEquals("config", t.core.document.text())
  }

  @Test
  fun highlightsTheRowOfTheLastEventAndNothingOutsideIt() {
    val t = CompletionHarness("", provider)
    t.type("co")
    t.pass(100)
    t.answer("cod", "config", "conn")
    t.event()
    t.type("n")
    t.list.select(2)
    assertEquals(1 to 2, t.event()?.let { it.selected to it.total })
    t.list.select(40)
    assertNull(t.event())
    t.list.select(-1)
    assertEquals(-1, t.event()?.selected)
  }

  @Test
  fun keepsTheHighlightInsideThe100RowsAnAppGets() {
    val t = CompletionHarness("", provider)
    t.type("co")
    t.pass(100)
    t.answer(*Array(250) { "co$it" })
    assertEquals(250 to 0, t.event()?.let { it.total to it.selected })
    assertEquals(CompletionKeyResult.Handled, t.list.key(CompletionKey.Up))
    assertEquals(100 to 99, t.event()?.let { it.rows.size to it.selected })
    t.list.key(CompletionKey.Down)
    assertEquals(0, t.event()?.selected)
    repeat(13) { t.list.key(CompletionKey.PageDown) }
    assertEquals(99, t.event()?.selected)
  }

  @Test
  fun enterAcceptsFromAHardwareKeyboardAndNeverFromTheScreen() {
    val hardware = CompletionHarness("console ")
    hardware.type("co")
    assertEquals("may be meant for the text", CompletionKeyResult.Pass, hardware.list.key(CompletionKey.Enter))
    hardware.pass(75)
    assertEquals(CompletionKeyResult.Accept, hardware.list.key(CompletionKey.Enter))
    // The same list with its first row highlighted, and an Enter the keyboard on the screen sent.
    hardware.list.onScreen = true
    assertEquals(CompletionKeyResult.Pass, hardware.list.key(CompletionKey.Enter))

    val screen = CompletionHarness("console ")
    screen.type("co", onScreen = true)
    screen.pass(75)
    assertEquals(-1, screen.event()?.selected)
    assertEquals(CompletionKeyResult.Pass, screen.list.key(CompletionKey.Enter))
  }

  // Some keyboard apps take the keys of a hardware keyboard and send the text themselves.
  @Test
  fun textFromAKeyboardAppCountsAsTypedOnTheScreenUnlessAKeyIsHeld() {
    val t = CompletionHarness("console ")
    fun commit(letter: String) {
      t.list.fromKeyboardApp()
      t.input { t.ime.commitText(letter, 1) }
    }
    val c = 31
    val o = 43
    // Fast typing: the next key goes down before the one before it comes up.
    t.list.keyDown(c, onScreen = false)
    commit("c")
    t.list.keyDown(o, onScreen = false)
    t.list.keyUp(c)
    commit("o")
    assertEquals(0, t.event()?.selected)
    t.list.keyUp(o)
    commit("n")
    assertEquals(-1, t.event()?.selected)
  }

  // Blur ends the keyboard's batch, and the letter in it must not open a list on an editor without the focus.
  @Test
  fun aBlurOrAHideInTheMiddleOfABatchOpensNothing() {
    val ends = mapOf<String, (CompletionHarness) -> Unit>(
      "blur" to {
        it.ime.reset()
        it.list.blur()
      },
      "hide" to {
        it.list.hide()
        it.ime.endBatchEdit()
        it.list.flush()
      },
    )
    for ((name, end) in ends) {
      val t = CompletionHarness("console ")
      t.type("c")
      t.ime.beginBatchEdit()
      t.input { t.ime.commitText("o", 1) }
      end(t)
      assertNull(name, t.event())
      assertFalse(name, t.list.open)
    }
  }

  @Test
  fun aBlurForgetsTheKeyThatIsDown() {
    val t = CompletionHarness("console ")
    t.list.keyDown(31, onScreen = false)
    t.list.blur()
    t.list.fromKeyboardApp()
    t.input { t.ime.commitText("co", 1) }
    assertEquals(-1, t.event()?.selected)
  }

  // Each call of the keyboard is a message of its own, so a parse, an answer or a call of the app can come between two.
  @Test
  fun nothingBetweenTwoCallsOfABatchUsesUpTheTypedLetter() {
    val between = mapOf<String, (CompletionHarness) -> Unit>(
      "a snapshot" to { it.list.afterSnapshot() },
      "a frame" to { it.event() },
      "an answer" to { it.list.answer(1, IntArray(0), "", false) },
      "a key" to { it.list.key(CompletionKey.Down) },
      "a caret call" to { it.core.setSelection(10, 10) },
    )
    for ((name, call) in between) {
      val t = CompletionHarness("console ")
      t.type("c")
      t.ime.beginBatchEdit()
      t.input { t.ime.commitText("o", 1) }
      call(t)
      t.ime.endBatchEdit()
      t.list.flush()
      assertEquals(name, listOf("console"), labels(t.event()))
    }
  }

  // Its offsets belong to the text before the batch.
  @Test
  fun aFrameInTheMiddleOfABatchReportsNothing() {
    val t = CompletionHarness("console ")
    t.type("co")
    t.event()
    t.ime.beginBatchEdit()
    t.input { t.ime.deleteSurroundingText(2, 0) }
    t.origin = 40f to -6f
    assertNull(t.event())
    t.ime.endBatchEdit()
    assertEquals(false, t.event()?.open)
  }

  @Test
  fun syncsOncePerBatch() {
    val t = CompletionHarness("console ")
    t.ime.beginBatchEdit()
    t.input { t.ime.commitText("c", 1) }
    t.input { t.ime.commitText("o", 1) }
    assertEquals(0, t.syncs)
    t.ime.endBatchEdit()
    t.list.flush()
    assertEquals(1, t.syncs)
    t.input { t.input { t.core.typeText("n") } }
    assertEquals(2, t.syncs)
  }

  @Test
  fun aPasteOpensNothingEvenWhenTheKeyboardCallsRightAfter() {
    val t = CompletionHarness("console ")
    t.core.insertText("co", ChangeOrigin.Input)
    t.input { t.ime.finishComposingText() }
    assertNull(t.event())
    t.input(typed = false) { t.core.insertText("n", ChangeOrigin.Input) }
    assertNull(t.event())
    t.type("s")
    assertEquals(true, t.event()?.open)
  }

  @Test
  fun aTapElsewhereClosesTheList() {
    val t = CompletionHarness("console ")
    t.type("co")
    t.event()
    t.core.setSelection(3, 3)
    assertEquals(false, t.event()?.open)
  }

  @Test
  fun doesNothingAtAllWhileItIsOff() {
    val t = CompletionHarness("console ", CompletionConfig(enabled = false))
    t.type("co")
    t.list.afterSnapshot()
    t.list.show()
    t.list.hide()
    assertEquals(CompletionKeyResult.Pass, t.list.key(CompletionKey.Enter))
    assertNull(t.event())
    assertEquals(0, t.syncs)
    assertFalse(t.list.accept(-1))
  }

  @Test
  fun turnedOffWithAnOpenListAndARequestItEndsBoth() {
    val t = CompletionHarness("console ", CompletionConfig(enabled = true, provider = true))
    t.type("co")
    t.pass(100)
    assertEquals(true, t.event()?.open)
    t.list.configure(CompletionConfig(enabled = false))
    assertEquals(false, t.event()?.open)
    assertEquals(2, t.requests.size)
    assertNull(t.requests[1])
  }

  // A strip has no highlight and leaves the arrows to the caret, so an app could mark nothing in a list that began as one.
  @Test
  fun anOpenListClosesWhenTheAppBeginsOrEndsToDrawIt() {
    val strip = CompletionConfig(enabled = true, display = CompletionDisplay.Strip)
    val own = strip.copy(display = CompletionDisplay.App)
    for ((before, after) in listOf(strip to own, own to strip)) {
      val t = CompletionHarness("console ", before)
      t.asStrip = true
      t.type("co")
      assertEquals(true, t.event()?.open)
      t.list.configure(before.copy(labels = before.labels.copy(empty = "Nothing")))
      assertTrue("other texts keep it", t.list.open)
      t.list.configure(after)
      assertEquals(false, t.event()?.open)
      t.type("n")
      assertEquals(true, t.event()?.open)
      assertEquals(after === strip, t.list.current.strip)
      if (after === own) {
        t.list.select(-1)
        assertEquals(-1, t.event()?.selected)
      }
    }
  }

  // The view that closes it is gone, and JavaScript with it.
  @Test
  fun closedItNeverCallsTheAppAgain() {
    val t = CompletionHarness("console ", CompletionConfig(enabled = true, provider = true))
    t.type("co")
    t.pass(100)
    t.event()
    t.type("n co")
    val sent = t.requests.size
    t.list.close()
    t.core.close()
    assertEquals(0, t.posted)
    // One the queue had already taken out.
    t.lastTask!!.run()
    t.list.answer(1, IntArray(0), "", false)
    t.list.touch()
    t.list.afterSnapshot()
    t.list.show()
    t.list.select(0)
    assertFalse(t.list.accept(-1))
    t.input {}
    assertNull(t.event())
    assertEquals(sent, t.requests.size)
  }
}

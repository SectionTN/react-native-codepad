package me.sectiontn.codepad.input

import android.view.KeyEvent
import java.io.File
import kotlin.random.Random
import me.sectiontn.codepad.core.EditorCore
import me.sectiontn.codepad.core.Range
import me.sectiontn.codepad.core.moved
import me.sectiontn.codepad.core.Selection
import me.sectiontn.codepad.core.TextMovement
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A keyboard in the linked stops of a snippet, whose copies in front of the caret wait for the end of its word. */
class ImeSnippetTest {
  private val call = "f(\${1:aa}, \$1, \${2:b}); // and a note"

  /** The second copy of the first stop is selected. */
  private fun inCopy(snippet: String = call, stop: String = "aa") = SnippetHarness(snippet).apply {
    core.selectText(stop, 2)
    assertTrue(core.snippets.state.active)
    changes.clear()
  }

  @Test
  fun aComposedWordGoesIntoTheCopyInFrontWhenItEnds() {
    val s = inCopy()
    for (word in listOf("c", "co", "count")) s.ime.setComposingText(word, 1)
    assertEquals("f(aa, count, b); // and a note", s.text)
    assertEquals(Range(6, 11), s.ime.composing)
    s.ime.finishComposingText()
    assertEquals("f(count, count, b); // and a note", s.text)
    assertEquals("behind the word", 14, s.caret)
    assertEquals(s.text, s.rebuilt("f(aa, aa, b); // and a note"))
  }

  @Test
  fun aWordThatIsCommittedHasItsCaretBehindIt() {
    for ((word, caret) in listOf("count" to 14, "a" to 6)) {
      val s = inCopy()
      s.ime.setComposingText("x", 1)
      s.ime.commitText(word, 1)
      assertEquals("f($word, $word, b); // and a note", s.text)
      assertEquals(caret, s.caret)
    }
  }

  // A pick from the keyboard's own row, which marks a word that is there already and has no group open.
  @Test
  fun aWordMarkedAndReplacedInOneBatchKeepsTheCaretAndTheOffsetsBehindIt() {
    val s = inCopy()
    s.ime.beginBatchEdit()
    s.ime.setComposingRegion(6, 8)
    s.ime.commitText("count", 1)
    assertEquals("f(count, count, b); // and a note", s.text)
    assertEquals(14, s.caret)
    // The keyboard has not heard of the copy yet, and counts from the text without it.
    s.ime.setSelection(8, 8)
    assertEquals("behind co", 11, s.caret)
    s.ime.setComposingRegion(6, 11)
    assertEquals(Range(9, 14), s.ime.composing)
    s.ime.replaceText(6, 11, "row", 1)
    assertEquals("f(row, row, b); // and a note", s.text)
    assertEquals(10, s.caret)
    s.ime.endBatchEdit()
    // It was told where the caret is, so its next offsets are those of the editor.
    s.ime.told()
    s.ime.setSelection(7, 7)
    assertEquals(7, s.caret)
  }

  @Test
  fun aLetterAndAPlaceInOneBatchMeanTheTextTheKeyboardKnows() {
    val s = inCopy()
    s.ime.beginBatchEdit()
    s.ime.commitText("q", 1)
    s.ime.commitText("rs", 1)
    s.ime.setSelection(7, 7)
    assertEquals("f(qrs, qrs, b); // and a note", s.text)
    assertEquals("behind q", 8, s.caret)
    s.ime.deleteSurroundingText(1, 0)
    s.ime.setSelection(8, 8)
    assertEquals("f(rs, rs, b); // and a note", s.text)
    assertEquals("behind rs", 8, s.caret)
  }

  // The copies behind the first stop come with each letter, and the word grows over the place the first of them had.
  @Test
  fun aPlaceNamedAfterAnyNumberOfLettersInTheFirstStopIsWhereItWas() {
    for (word in listOf("co", "count", "counter", "aVeryLongNameThatGoesOn")) {
      val s = SnippetHarness("f(\${1:x}, \$1);")
      for (letter in word) s.ime.commitText(letter.toString(), 1)
      s.ime.setComposingRegion(2, 2 + word.length)
      s.ime.commitText(word + "s", 1)
      assertEquals("f(${word}s, ${word}s);", s.text)
      assertEquals(2 + word.length + 1, s.caret)
      val batch = SnippetHarness("f(\${1:x}, \$1);")
      batch.ime.beginBatchEdit()
      for (letter in word) batch.ime.commitText(letter.toString(), 1)
      batch.ime.setSelection(2 + word.length, 2 + word.length)
      assertTrue("$word ended the snippet", batch.core.snippets.state.active)
      assertEquals(2 + word.length, batch.caret)
    }
  }

  @Test
  fun aPlaceTheKeyboardWorkedOutFromWhatItReadIsNotMovedAgain() {
    val s = inCopy()
    s.ime.beginBatchEdit()
    s.ime.commitText("count", 1)
    val read = s.ime.surroundings(50, 50)
    val caret = read.offset + read.selStart
    assertEquals(14, caret)
    s.ime.setComposingRegion(caret - 5, caret)
    s.ime.commitText("total", 1)
    assertEquals("f(total, total, b); // and a note", s.text)
    assertEquals(14, s.caret)
  }

  // The app edits in the middle of a batch, whose later places know neither that edit nor the copy before it.
  @Test
  fun anEditOfTheAppBetweenTwoCallsMovesThePlacesBehindIt() {
    val s = inCopy()
    s.ime.commitText("count", 1)
    s.core.replace(0, 0, "// ")
    s.ime.setComposingRegion(6, 11)
    assertEquals(Range(12, 17), s.ime.composing)
    s.ime.commitText("total", 1)
    assertEquals("// f(total, total, b); // and a note", s.text)
  }

  // A key runs outside of the session. Its first change is the keyboard's own and the next ones are not.
  @Test
  fun aKeyTheKeyboardSendsIsItsOwnEditAndItsCopiesAreNot() {
    val s = inCopy()
    s.ime.commitText("count", 1)
    s.ime.told()
    s.ime.key { s.core.backspace() }
    assertEquals("f(coun, coun, b); // and a note", s.text)
    s.ime.setSelection(15, 16)
    assertEquals("the b, which the keyboard has at 15", "b", s.core.document.text(s.core.selection.min, s.core.selection.max))
  }

  // The view ends the step of a word before such a key, which lets its waiting copies in.
  @Test
  fun aKeyThatOnlyMovesTheCaretCountsTheCopiesItLetsInOnce() {
    val s = inCopy()
    s.ime.setComposingText("total", 1)
    s.ime.finishComposingText()
    s.ime.setSelection(6, 7)
    s.ime.setComposingText("", 1)
    s.ime.key {
      s.ime.endStep()
      s.core.move(TextMovement.Unit.Char, forward = true, extend = false)
    }
    assertEquals("f(otal, otal, b); // and a note", s.text)
    s.ime.setComposingRegion(6, 10)
    assertEquals(Range(8, 12), s.ime.composing)
  }

  @Test
  fun aKeyThatEmptiesAStopRightBehindItsCopyLeavesTheCopyInFront() {
    val s = SnippetHarness("\${1:word}\$1")
    s.core.setSelection(4, 8)
    s.ime.commitText("y", 1)
    s.ime.key { s.core.backspace() }
    s.ime.setComposingText("yzx", 0)
    s.ime.finishComposingText()
    assertEquals("yzxyzx", s.text)
    s.ime.setComposingRegion(4, 6)
    assertEquals(Range(3, 5), s.ime.composing)
  }

  // Both halves of the pair are what was typed, and the copies are not.
  @Test
  fun aBracketAroundASelectedStopMovesThePlacesBehindItsFirstHalf() {
    for (snippet in listOf("f(\${1:aaa}, \${2:b})", "f(\${1:aaa}, \$1)")) {
      for (type in listOf<(SnippetHarness) -> Unit>({ it.ime.commitText("(", 1) }, { s -> s.ime.key { s.core.typeText("(") } })) {
        val s = SnippetHarness(snippet)
        type(s)
        assertEquals("f((aaa), ", s.text.take(9))
        s.ime.setSelection(3, 3)
        assertEquals(s.text, 3, s.caret)
      }
    }
  }

  @Test
  fun aCopyThatGrowsRightAtTheCaretStandsInFrontOfIt() {
    val s = SnippetHarness("\${1:a}\$1;")
    s.core.setSelection(1, 2)
    s.ime.setComposingText("ab", 0)
    s.ime.finishComposingText()
    assertEquals("abab;", s.text)
    assertEquals(2, s.caret)
    s.ime.setComposingRegion(1, 3)
    assertEquals(Range(2, 4), s.ime.composing)
  }

  // The keyboard knows the text of its stop and where it was told that it begins, and names its places from there.
  @Test
  fun anyCallsOfAKeyboardMeanTheTextItKnows() {
    val layouts = listOf("f(\${1:x}, \$1, \$1);", "\$1 = [\$1 \$1]", "\${1:word}\$1", "a\$1b\$1")
    for (seed in 0 until 3000) {
      val random = Random(seed)
      val s = SnippetHarness(layouts[seed % layouts.size], before = "in front ", after = " behind")
      fun stop() = s.core.snippets.state.range
      val copies = s.core.snippets.stops.count { it.current || it.copy }
      repeat(random.nextInt(copies)) { s.core.selectStop(random.nextInt(copies)) }
      val model = Typed(s.core.document.text(stop().start, stop().end), stop().start)
      val log = StringBuilder("seed $seed")
      repeat(1 + random.nextInt(25)) {
        val restarts = s.restarts
        val edits = random.nextInt(8) == 0
        when {
          edits -> {
            s.ime.endStep()
            s.core.replace(0, random.nextInt(3), "app")
            log.append("\n  an edit of the app in front")
          }
          random.nextInt(8) == 0 -> {
            s.ime.endStep()
            log.append("\n  a tap where the caret is")
          }
          else -> log.append("\n  ").append(model.call(random, s.ime, s.core))
        }
        // The view starts the keyboard again when a copy is a part of its word.
        if (s.ime.lost || s.restarts > restarts) {
          s.ime.reset()
          model.mark = null
          model.start = stop().start
        }
        if (edits || random.nextInt(3) == 0) {
          s.ime.told()
          model.start = stop().start
          log.append(", told")
        }
        assertTrue("$log: the snippet is over in ${s.text}", s.core.snippets.state.active)
        val at = stop()
        assertEquals("$log: the text in ${s.text}", model.text, s.core.document.text(at.start, at.end))
        assertEquals("$log: the selection in ${s.text}", Selection(at.start + model.anchor, at.start + model.head), s.core.selection)
        assertEquals("$log: the mark in ${s.text}", model.mark?.let { Range(at.start + it.start, at.start + it.end) }, s.ime.composing)
      }
      s.ime.finishComposingText()
      for (stop in s.core.snippets.stops) {
        if (stop.current || stop.copy) assertEquals("$log: a copy in ${s.text}", model.text, s.core.document.text(stop.range.start, stop.range.end))
      }
      s.core.close()
    }
  }

  private fun EditorCore.selectStop(n: Int) {
    val range = snippets.stops.filter { it.current || it.copy }[n].range
    setSelection(range.start, range.end)
  }

  /** What a keyboard believes of the stop it types in: its text, and where it begins as far as it was told. */
  private class Typed(var text: String, var start: Int) {
    var anchor = 0
    var head = text.length
    var mark: Range? = null
    private val low get() = minOf(anchor, head)
    private val high get() = maxOf(anchor, head)

    // Its second half goes with the first.
    private fun emptyPair() = low == high && text.getOrNull(low - 1) == '(' && text.getOrNull(low) == ')'

    private fun put(from: Int, to: Int, with: String, position: Int) {
      text = text.replaceRange(from, to, with)
      anchor = if (position > 0) from + with.length else from
      head = anchor
    }

    /** Makes one call at random, and the same in its own text. */
    fun call(random: Random, ime: ImeSession, core: EditorCore): String {
      fun place() = random.nextInt(text.length + 1)
      val word = List(random.nextInt(4)) { "abc"[random.nextInt(3)] }.joinToString("")
      val position = if (random.nextInt(6) == 0) 0 else 1
      when (random.nextInt(14)) {
        10 -> if (high > 0) {
          ime.key {
            ime.finishComposingText()
            core.backspace()
          }
          mark = null
          put(if (low == high) low - 1 else low, if (emptyPair()) high + 1 else high, "", 1)
          return "the Backspace key"
        }
        11 -> if (high < text.length || low < high) {
          ime.key {
            ime.endStep()
            core.move(TextMovement.Unit.Char, forward = true, extend = false)
          }
          head = if (low == high) head + 1 else high
          anchor = head
          return "the Right key"
        }
        12 -> {
          ime.key {
            ime.finishComposingText()
            core.typeText("d")
          }
          mark = null
          put(low, high, "d", 1)
          return "the D key"
        }
        13 -> if (low < high) {
          ime.finishComposingText()
          mark = null
          if (random.nextBoolean()) ime.commitText("(", 1) else ime.key { core.typeText("(") }
          val (from, to) = low to high
          text = text.substring(0, from) + "(" + text.substring(from, to) + ")" + text.substring(to)
          anchor = from + 1
          head = to + 1
          return "a bracket around the selection"
        }
        0, 1, 2 -> {
          ime.commitText(word, position)
          val region = mark ?: Range(low, high)
          mark = null
          // Nothing to put in and nothing to take away leaves the caret where it is.
          put(region.start, region.end, word, position)
          return "commitText($word, $position)"
        }
        3, 4 -> {
          ime.setComposingText(word, position)
          val region = mark ?: Range(low, high)
          put(region.start, region.end, word, position)
          mark = Range(region.start, region.start + word.length)
          return "setComposingText($word, $position)"
        }
        5 -> {
          val (a, b) = place() to place()
          ime.setComposingRegion(start + a, start + b)
          mark = if (a == b) null else Range(minOf(a, b), maxOf(a, b))
          return "setComposingRegion($a, $b)"
        }
        6 -> {
          ime.finishComposingText()
          mark = null
          return "finishComposingText()"
        }
        7 -> {
          val (a, b) = place() to place()
          ime.setSelection(start + a, start + b)
          anchor = a
          head = b
          return "setSelection($a, $b)"
        }
        8 -> {
          val (a, b) = place() to place()
          ime.replaceText(start + a, start + b, word, position)
          mark = null
          put(minOf(a, b), maxOf(a, b), word, position)
          return "replaceText($a, $b, $word, $position)"
        }
        else -> {
          val from = minOf(low, mark?.start ?: low)
          val to = maxOf(high, mark?.end ?: high)
          val before = random.nextInt(from + 1)
          // One letter in front of the caret is a Backspace.
          val pair = before == 1 && mark == null && emptyPair()
          val after = if (pair) 1 else random.nextInt(text.length - to + 1)
          ime.deleteSurroundingText(before, if (pair) 0 else after)
          text = text.removeRange(to, to + after).removeRange(from - before, from)
          anchor -= before
          head -= before
          mark = mark?.let { Range(it.start - before, it.end - before) }
          return "deleteSurroundingText($before, $after)"
        }
      }
      return "nothing"
    }
  }

  @Test
  fun aWordReplacedByItsPlaceLandsInTheStopAndNotBesideIt() {
    val s = inCopy()
    for (word in listOf("w", "wr", "wro")) s.ime.setComposingText(word, 1)
    s.ime.replaceText(6, 9, "world", 1)
    assertEquals("f(world, world, b); // and a note", s.text)
    assertEquals(14, s.caret)
    assertNull(s.ime.composing)
    assertEquals(s.text, s.rebuilt("f(aa, aa, b); // and a note"))
  }

  @Test
  fun aCaretPutInFrontOfTheTextStaysThere() {
    val s = inCopy()
    s.ime.commitText("count", 0)
    assertEquals("f(count, count, b); // and a note", s.text)
    assertEquals("in front of the word", 9, s.caret)
    val typed = inCopy()
    typed.ime.commitText("q", 0)
    assertEquals("f(q, q, b); // and a note", typed.text)
    assertEquals(5, typed.caret)
  }

  @Test
  fun backspaceAndDeleteLeaveTheCaretOfTheCore() {
    val s = inCopy("f(\${1:abcd}, \$1, \${2:b})", "abcd")
    s.selectAt(10)
    s.ime.deleteSurroundingText(1, 0)
    assertEquals("f(acd, acd, b)", s.text)
    assertEquals(8, s.caret)
    s.ime.deleteSurroundingText(0, 1)
    assertEquals("f(ad, ad, b)", s.text)
    assertEquals(7, s.caret)
    s.ime.deleteSurroundingTextInCodePoints(1, 1)
    assertEquals("f(, , b)", s.text)
    assertEquals(4, s.caret)
    s.ime.commitText("x", 1)
    assertEquals("f(x, x, b)", s.text)
    assertEquals(6, s.caret)
  }

  @Test
  fun aDeleteBesideAMarkedWordKeepsTheMarkOnIt() {
    for ((before, after, left) in listOf(Triple(1, 1, "bc"), Triple(1, 0, "bcd"), Triple(0, 1, "abc"))) {
      val s = inCopy("f(\${1:abcd}, \$1, \${2:b})", "abcd")
      s.selectAt(10)
      s.ime.setComposingRegion(9, 11)
      s.ime.deleteSurroundingText(before, after)
      assertEquals("f($left, $left, b)", s.text)
      assertEquals("$before and $after", "bc", s.ime.composing!!.let { s.core.document.text(it.start, it.end) })
      assertEquals("$before and $after", s.ime.composing!!.start + 1, s.caret)
    }
  }

  @Test
  fun aWordInTheFirstStopChangesTheCopiesBehindItWithEachLetter() {
    val s = SnippetHarness(call)
    for (word in listOf("r", "ro", "row")) {
      s.ime.setComposingText(word, 1)
      assertEquals("f($word, $word, b); // and a note", s.text)
      assertEquals(Range(2, 2 + word.length), s.ime.composing)
      assertEquals(2 + word.length, s.caret)
    }
    s.ime.finishComposingText()
    s.ime.commitText("s", 1)
    assertEquals("f(rows, rows, b); // and a note", s.text)
    assertEquals(6, s.caret)
  }

  // A tap, a key or an edit of the app ends the word in the core. The keyboard does not know it and goes on with it.
  @Test
  fun aWordThatGoesOnAfterItsStepEndedStaysOnePiece() {
    val code = "function \${1:aa}() {\n  one;\n  two;\n  three;\n  return \$1;\n}"
    fun text(name: String) = code.replace("\${1:aa}", name).replace("\$1", name)
    val ends = mapOf<String, (SnippetHarness) -> Unit>(
      "a tap where the caret is" to { s ->
        val at = s.caret
        val moved = s.ime.endStep()
        s.core.setSelection(moved.moved(at), moved.moved(at))
      },
      "an edit of the app elsewhere" to { s ->
        val at = s.text.indexOf("two")
        val moved = s.ime.endStep()
        s.core.replace(moved.moved(at), moved.moved(at + 3), "two")
      },
    )
    for ((how, end) in ends) {
      val s = SnippetHarness(code)
      s.core.selectText("aa", 2)
      s.changes.clear()
      s.ime.setComposingText("c", 1)
      s.ime.setComposingText("co", 1)
      end(s)
      assertEquals("$how: both have it", text("co"), s.text)
      assertEquals("$how: the keyboard's mark moved along", "co", s.ime.composing!!.let { s.core.document.text(it.start, it.end) })
      assertEquals(how, 0, s.restarts)
      for (word in listOf("cou", "coun", "count", "counts")) {
        s.ime.setComposingText(word, 1)
        // A caret one letter off after each of them is repaired by some ways to commit, so the end alone tells nothing.
        assertEquals("$how: behind $word", s.text.lastIndexOf(word) + word.length, s.caret)
        assertEquals("$how: what the keyboard reads", word, s.ime.textBeforeCursor(word.length))
        assertEquals("$how: the mark", Range(s.caret - word.length, s.caret), s.ime.composing)
      }
      s.ime.commitText("counts", 1)
      assertEquals("counts", s.ime.textBeforeCursor(6))
      s.ime.commitText("Q", 1)
      assertEquals(how, text("countsQ"), s.text)
      assertEquals(how, s.text.lastIndexOf("countsQ") + 7, s.caret)
      assertEquals(how, s.text, s.rebuilt(text("aa")))
    }
  }

  @Test
  fun anOffsetInACopyThatGetsShorterStaysInIt() {
    val s = inCopy("f(\${1:word}, \$1, \${2:b})", "word")
    s.ime.setComposingText("ab", 1)
    val moved = s.ime.endStep()
    assertEquals("f(ab, ab, b)", s.text)
    assertEquals(listOf(2, 3, 4, 4, 5), listOf(2, 3, 5, 6, 7).map { moved.moved(it) })
  }

  @Test
  fun anEditOfTheAppFollowsTheCopiesThatWaitedForTheWord() {
    val s = inCopy()
    s.ime.setComposingText("count", 1)
    val at = s.text.indexOf("note")
    val moved = s.ime.endStep()
    s.core.replace(moved.moved(at), moved.moved(at + 4), "word")
    assertEquals("f(count, count, b); // and a word", s.text)
    assertEquals(listOf("count", "count", "word"), s.changes.map { it.first.inserted })
    val revisions = s.changes.map { it.first.revision }
    assertEquals("in the order they were made", revisions.sorted(), revisions)
    assertEquals(s.text, s.rebuilt("f(aa, aa, b); // and a note"))
  }

  // `${1:Name}Props`, where the keyboard sends the whole word for a letter typed at the end of the stop.
  @Test
  fun aLetterAtTheEdgeOfAStopGoesWhereTheCaretIs() {
    fun typed(text: String): SnippetHarness {
      val s = SnippetHarness("type \${1:Name}Props = \$1;")
      s.selectAt(9)
      s.ime.setComposingRegion(5, 14)
      s.ime.setComposingText(text, 1)
      return s
    }
    assertEquals("type NamePProps = NameP;", typed("NamePProps").text)
    assertEquals("type NamesProps = Names;", typed("NamesProps").text)
    val twice = SnippetHarness("type \${1:See}erProps = \$1;")
    twice.selectAt(8)
    twice.ime.setComposingRegion(5, 15)
    twice.ime.setComposingText("SeerProps", 1)
    assertEquals("the letter in front of the caret goes", "type SeerProps = Se;", twice.text)
  }

  @Test
  fun aCopyInTheMiddleOfTheComposedTextStartsTheKeyboardAgain() {
    val s = SnippetHarness("<\${1:ab}_\$1>")
    s.ime.setComposingRegion(1, 6)
    s.selectAt(3)
    s.ime.setComposingText("abc_ab", 1)
    assertEquals("<abc_abc>", s.text)
    assertTrue("its text is not the editor's any more", s.ime.lost)
    assertNull(s.ime.composing)
    s.ime.reset()
    assertEquals(false, s.ime.lost)
  }

  @Test
  fun oneCallOfAKeyboardGivesTheAppOneText() {
    val calls = mapOf<String, (ImeSession) -> Unit>(
      "deletes on both sides" to { it.deleteSurroundingText(1, 1) },
      "a marked word that is replaced" to { it.commitText("row", 1) },
      "a word by its place" to { it.replaceText(9, 11, "row", 1) },
    )
    for ((how, call) in calls) {
      val s = inCopy("f(\${1:abcd}, \$1, \${2:b})", "abcd")
      s.selectAt(10)
      if (how.startsWith("a marked")) s.ime.setComposingRegion(8, 12)
      val texts = ArrayList<String>()
      s.core.onTextChange = { texts.add(s.text) }
      call(s.ime)
      assertEquals(how, listOf(s.text), texts)
      assertTrue("$how: ${s.changes.size}", s.changes.size > 1)
    }
  }

  @Test
  fun aLostFocusWritesTheCopiesThatWait() {
    val s = inCopy()
    s.ime.setComposingText("count", 1)
    s.ime.reset()
    assertEquals("f(count, count, b); // and a note", s.text)
    assertEquals(s.text, s.rebuilt("f(aa, aa, b); // and a note"))
    assertEquals(Selection(14, 14), s.core.selection)
  }

  // What keyboards sent on a phone, played where the text of the session is the later of two linked stops.
  @Test
  fun everyRecordedSessionWorksInALaterCopy() {
    val dir = File(System.getProperty("codepad.imeDir") ?: "../tests/ime")
    var played = 0
    for (file in dir.listFiles { f -> f.name.endsWith(".json") }!!.sortedBy { it.name }) {
      val sessions = JSONObject(file.readText()).getJSONArray("sessions")
      for (i in 0 until sessions.length()) {
        play(sessions.getJSONObject(i), "${file.nameWithoutExtension} session ${i + 1}")
        played++
      }
    }
    assertTrue("$played", played > 10)
  }

  private fun play(session: JSONObject, label: String) {
    val initial = session.getJSONObject("initial")
    val stop = initial.getString("text")
    val escaped = stop.replace(Regex("[\\\\$}]")) { "\\" + it.value }
    val s = SnippetHarness("\${1:$escaped}\n\$1\n\${2:b}")
    // The text of both copies, as the last call left the one the caret is in.
    fun start() = s.core.snippets.stops.first { it.current }.range.start
    val sel = initial.getJSONArray("selection")
    s.core.setSelection(stop.length + 1 + sel.getInt(0), stop.length + 1 + sel.getInt(1))
    val calls = ImeReplayTest(session, label)
    val steps = session.getJSONArray("steps")
    for (i in 0 until steps.length()) {
      val step = steps.getJSONObject(i)
      val call = step.getString("call")
      val where = "$label step ${i + 1} ($call)"
      if (call in READS) continue
      val args = JSONArray((step.optJSONArray("args") ?: JSONArray()).toString())
      // The keyboard counts from the text it was told last.
      val from = if (s.ime.batchDepth == 0) start().also { s.ime.told(); begin = it } else begin
      // At the start of a file it does nothing, and here it would take what is in front of the stop.
      if (call == "sendKeyEvent" && args.getInt(1) == KeyEvent.KEYCODE_DEL && s.core.selection.max == from) continue
      if (call in PLACES) for (at in 0..1) args.put(at, args.getInt(at) + from)
      calls.dispatch(s.core, s.ime, call, args, where)
      assertTrue("$where ended the snippet", s.core.snippets.state.active)
      val now = s.core.snippets.state.range
      val after = step.optJSONObject("after") ?: continue
      after.optJSONArray("sel")?.let {
        assertEquals("$where selection", Selection(it.getInt(0) + now.start, it.getInt(1) + now.start), s.core.selection)
      }
      if (after.has("comp")) {
        val expected = after.optJSONArray("comp")?.let { Range(it.getInt(0) + now.start, it.getInt(1) + now.start) }
        assertEquals("$where composing", expected, s.ime.composing)
      }
      if (!after.has("text")) continue
      val text = after.getString("text")
      assertEquals("$where text", text, s.core.document.text(now.start, now.end))
      // The copy in front waits for the end of a word.
      if (s.ime.composing == null) assertEquals("$where copies", "$text\n$text\nb", s.text)
    }
  }

  private var begin = 0

  private companion object {
    val PLACES = setOf("setComposingRegion", "setSelection", "select", "replaceText")
    val READS = setOf("getTextBeforeCursor", "getTextAfterCursor", "getSelectedText", "getSurroundingText")
  }
}

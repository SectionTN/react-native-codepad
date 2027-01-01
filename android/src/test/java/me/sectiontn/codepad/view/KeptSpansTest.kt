package me.sectiontn.codepad.view

import kotlin.random.Random
import me.sectiontn.codepad.core.Change
import me.sectiontn.codepad.core.EditorCore
import me.sectiontn.codepad.input.acceptSnippet
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class KeptSpansTest {
  /** An editor that shows its first lines, each letter with its own code as its style, and keeps what the last parse gave. */
  private class Shown(text: String, private val lines: Int = 1000) {
    val core = EditorCore(text)
    val kept = KeptSpans()
    private val cache = HashMap<Int, IntArray>()

    init {
      core.onChange = { change, _ ->
        val doc = core.document
        val line = doc.lineAt(change.start)
        kept.edited(line, change.start - doc.lineStart(line), change) { cache[it] }
        val last = line + change.removed.count { it == '\n' }
        val delta = change.inserted.count { it == '\n' } - (last - line)
        val moved = cache.filterKeys { it < line || it > last }.mapKeys { (at, _) -> if (at > last) at + delta else at }
        cache.clear()
        cache.putAll(moved)
      }
      parsed()
    }

    /** Every drawn line has the styles of its letters. */
    fun parsed() {
      cache.clear()
      kept.clear()
      for (line in 0 until minOf(lines, core.document.lineCount)) {
        val text = text(line)
        cache[line] = IntArray(text.length * 3) { if (it % 3 == 2) text[it / 3].code else it / 3 + it % 3 }
      }
    }

    fun text(line: Int) = core.document.line(line).toString()

    /** The letters of a line that are painted, and a dot for one without a color or with another letter's. */
    fun painted(line: Int): String {
      val text = text(line)
      val out = CharArray(text.length) { '.' }
      val spans = cache[line] ?: kept[line] ?: return String(out)
      for (i in spans.indices step 3) for (at in spans[i] until spans[i + 1]) {
        // A new letter takes the color in front of it until the parse.
        out[at] = if (text[at].code == spans[i + 2]) text[at] else if (text[at] in NEW) '.' else '?'
      }
      return String(out)
    }
  }

  @Test
  fun aLetterInALinkedStopKeepsTheColorsOfEveryLineItIsOn() {
    val s = Shown("")
    s.core.acceptSnippet("let \${1:x} = 1;\nf(\$1, \$1);\nreturn \$1;")
    s.parsed()
    s.core.typeText("q")
    assertEquals(listOf("let q = 1;", "f(q, q);", "return q;"), List(3) { s.text(it) })
    assertEquals(listOf("let . = 1;", "f(., .);", "return .;"), List(3) { s.painted(it) })
  }

  @Test
  fun enterInALinkedStopKeepsTheColorsInFrontOfItAndBehindIt() {
    val s = Shown("")
    s.core.acceptSnippet("let \${1:x} = 1;\nf(\$1, \$1);\nreturn \$1;")
    s.parsed()
    s.core.insertNewline()
    assertEquals(listOf("let ", " = 1;", "f(", ", ", ");", "return ", ";"), List(7) { s.text(it) })
    for (line in 0 until 7) assertEquals(s.text(line), s.painted(line))
  }

  @Test
  fun aTextOfSeveralLinesThatGoesKeepsWhatIsLeftOfItsFirstAndLast() {
    val s = Shown("first one\nsecond\nthird one\nlast")
    s.core.replace(6, 17 + 6, "x")
    assertEquals("first xone", s.text(0))
    assertEquals("first .one", s.painted(0))
    assertEquals("last", s.painted(1))
    s.core.replace(0, 0, "a\nb")
    assertEquals(listOf("a", "bfirst xone", "last"), List(3) { s.text(it) })
    assertEquals(listOf(".", ".first .one", "last"), List(3) { s.painted(it) })
  }

  @Test
  fun anyEditsPaintNoLetterInTheColorOfAnother() {
    val random = Random(7)
    val s = Shown(List(30) { line -> "line $line of ${('a' + line % 26).toString().repeat(5)}" }.joinToString("\n"))
    repeat(400) { step ->
      val length = s.core.document.length
      val start = random.nextInt(length + 1)
      val end = minOf(length, start + if (random.nextInt(4) == 0) random.nextInt(40) else random.nextInt(3))
      val marks = listOf("", "#", "##", "\n", "\n#", "#\n#\n")
      val before = List(s.core.document.lineCount) { s.painted(it) }.joinToString("\n")
      s.core.replace(start, end, marks[random.nextInt(marks.size)])
      val after = List(s.core.document.lineCount) { s.painted(it) }.joinToString("\n")
      assertTrue("step $step: $after", '?' !in after)
      // What stood in front of the edit and behind it is painted as it was.
      assertEquals("step $step", before.substring(0, start), after.substring(0, start))
      assertEquals("step $step", before.substring(end), after.substring(after.length - (length - end)))
    }
  }

  @Test
  fun manyEditsBeforeAFrameKeepNoMoreThanTheEditedLines() {
    val s = Shown(List(50) { "line $it" }.joinToString("\n"))
    repeat(2000) { s.core.replace(0, 0, "\n") }
    assertTrue("${s.kept.size}", s.kept.size <= KeptSpans.MOST)
    val plain = Shown("a\nb", lines = 0)
    repeat(20) { plain.core.replace(0, 0, "x\n") }
    assertEquals("lines without colors keep nothing", 0, plain.kept.size)
  }

  // Each edit goes through all the spans of its line, so a replace all in a minified file would take seconds.
  @Test
  fun aLongLineGivesItsColorsUpAfterSomeEditsAndAnOrdinaryOneDoesNot() {
    fun edited(spans: Int, edits: Int): IntArray? {
      val kept = KeptSpans()
      val line = IntArray(spans * 3) { if (it % 3 == 2) 7 else it / 3 * 3 + it % 3 }
      for (i in 0 until edits) kept.edited(0, 0, Change(0, "", "x", i)) { line.takeIf { i == 0 } }
      return kept[0]
    }
    assertNull(edited(spans = 20_000, edits = 4000))
    assertEquals("a letter in a linked stop with 100 copies on one line", 300 * 3, edited(spans = 300, edits = 101)?.size)
    assertEquals("a few letters in a long one", 20_000 * 3, edited(spans = 20_000, edits = 10)?.size)
  }

  @Test
  fun aLineThatLosesAllItsColorsIsForgotten() {
    val kept = KeptSpans()
    kept.keep(3, intArrayOf(0, 2, 5))
    assertArrayEquals(intArrayOf(0, 2, 5), kept[3])
    kept.edited(3, 0, Change(0, "ab", "", 1)) { null }
    assertNull(kept[3])
    assertEquals(0, kept.size)
  }

  private companion object {
    // What the tests type and no text has.
    const val NEW = "#q"
  }
}

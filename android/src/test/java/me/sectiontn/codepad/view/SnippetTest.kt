package me.sectiontn.codepad.view

import android.view.KeyEvent
import java.io.File
import me.sectiontn.codepad.core.CompletionDisplay
import me.sectiontn.codepad.core.EditorCore
import me.sectiontn.codepad.core.Range
import me.sectiontn.codepad.core.SnippetState
import me.sectiontn.codepad.core.SnippetStop
import me.sectiontn.codepad.input.KeyCommands
import me.sectiontn.codepad.input.SnippetKey
import me.sectiontn.codepad.input.acceptSnippet
import me.sectiontn.codepad.input.selectText
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/** The rules for the stops of a snippet that every platform has in common, and what Android adds to them. */
class SnippetTest {
  private val tables = JSONObject(File(File(System.getProperty("codepad.vectorsDir") ?: "../tests/vectors"), "views/snippet.json").readText())

  private fun rows(table: String): List<JSONObject> = tables.getJSONArray(table).let { a -> List(a.length()) { a.getJSONObject(it) } }

  private fun JSONObject.text(name: String): String? = if (isNull(name)) null else getString(name)

  private fun strings(array: JSONArray?): List<String> = array?.let { a -> List(a.length()) { a.getString(it) } } ?: emptyList()

  @Test
  fun keys() {
    val codes = mapOf(
      "Tab" to KeyEvent.KEYCODE_TAB, "Escape" to KeyEvent.KEYCODE_ESCAPE, "Enter" to KeyEvent.KEYCODE_ENTER,
      "ArrowDown" to KeyEvent.KEYCODE_DPAD_DOWN,
    )
    // As a real keyboard reports them, with the side of the key.
    val meta = mapOf(
      "shift" to (KeyEvent.META_SHIFT_ON or KeyEvent.META_SHIFT_LEFT_ON), "ctrl" to (KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON),
      "alt" to (KeyEvent.META_ALT_ON or KeyEvent.META_ALT_LEFT_ON), "meta" to (KeyEvent.META_META_ON or KeyEvent.META_META_LEFT_ON),
    )
    val does = mapOf("next" to SnippetKey.Next, "previous" to SnippetKey.Previous, "end" to SnippetKey.End)
    for (row in rows("keys")) {
      val held = strings(row.optJSONArray("with")).fold(KeyEvent.META_NUM_LOCK_ON) { all, name -> all or meta.getValue(name) }
      val key = KeyCommands.snippetKey(codes.getValue(row.getString("key")), held, row.optBoolean("composing"))
      assertEquals(row.getString("name"), row.text("does")?.let { does.getValue(it) }, key)
    }
  }

  @Test
  fun chip() {
    val displays = mapOf(
      "auto" to CompletionDisplay.Auto, "popup" to CompletionDisplay.Popup, "strip" to CompletionDisplay.Strip, "none" to CompletionDisplay.App,
    )
    val says = mapOf("next" to SnippetChip.Next, "done" to SnippetChip.Done)
    for (row in rows("chip")) {
      val state = SnippetState(row.getBoolean("active"), hasPrevious = false, row.optBoolean("last"), Range(0, 0), 1)
      val chip = snippetChip(state, displays.getValue(row.getString("display")), row.getBoolean("docked"), stripOpen = row.text("list") == "strip")
      assertEquals(row.getString("name"), row.text("says")?.let { says.getValue(it) }, chip)
    }
  }

  @Test
  fun looks() {
    for (row in rows("looks")) {
      val flags = strings(row.getJSONArray("flags"))
      val stop = SnippetStop(Range(4, if ("empty" in flags) 4 else 5), "current" in flags, "copy" in flags, "last" in flags)
      assertEquals("${row.getString("name")}: fill", if (row.getBoolean("fill")) 0x17102030 else 0, StopLook.fill(stop, 0xFF102030.toInt()))
      assertEquals("${row.getString("name")}: line", if (row.getBoolean("line")) 0x59102030 else 0, StopLook.line(stop, 0xFF102030.toInt()))
    }
    val current = SnippetStop(Range(0, 1), current = true, copy = false, last = false)
    assertEquals("a foreground that is half clear keeps its share", 0x2DFFFFFF, StopLook.line(current, 0x80FFFFFF.toInt()))
  }

  /** A core that only says where the snippet is, and counts how often it is asked. */
  private class Said(var listens: Boolean = true) {
    var asked = 0
    var now: SnippetState = NONE
    val sent = ArrayList<SnippetEvent?>()
    val controller = SnippetController(
      object : SnippetController.Source {
        override val state: SnippetState
          get() {
            asked++
            return now
          }
        override val stops: List<SnippetStop> get() = emptyList()
      },
    ) { if (listens) { e -> sent.add(e) } else null }
  }

  @Test
  fun events() {
    for (row in rows("events")) {
      val s = Said()
      val frames = row.getJSONArray("frames")
      for (i in 0 until frames.length()) {
        val frame = frames.getJSONObject(i)
        val snippet = frame.optJSONObject("snippet")
        s.now = if (snippet == null) NONE else {
          SnippetState(true, snippet.getBoolean("hasPrevious"), snippet.getBoolean("last"), Range(snippet.getInt("start"), snippet.getInt("end")), 1)
        }
        if (snippet != null) s.controller.accepted() else s.controller.touch()
        s.controller.report()
        val event = snippet?.let { SnippetEvent(s.now.range, s.now.hasPrevious, s.now.nextIsLast) }
        assertEquals("${row.getString("name")}, frame $i", if (frame.optBoolean("sends")) listOf(event) else emptyList<SnippetEvent?>(), s.sent)
        s.sent.clear()
      }
    }
  }

  @Test
  fun theCoreIsAskedNothingUntilSomethingIsAcceptedAndNothingOnceItEnded() {
    val s = Said()
    fun frames() = repeat(3) {
      s.controller.touch()
      assertEquals(false, s.controller.active)
      assertEquals(emptyList<SnippetStop>(), s.controller.stops)
      s.controller.report()
    }
    frames()
    assertEquals(0, s.asked)
    s.now = SnippetState(true, false, false, Range(0, 1), 1)
    s.controller.accepted()
    s.controller.touch()
    s.controller.touch()
    repeat(3) { assertTrue(s.controller.active) }
    assertEquals("once for any number of changes", 2, s.asked)
    s.now = NONE
    s.controller.touch()
    assertEquals(false, s.controller.active)
    frames()
    assertEquals(3, s.asked)
  }

  @Test
  fun anAppThatListensLaterAndOneWhoseDocumentGoesHearIt() {
    val s = Said(listens = false)
    s.now = SnippetState(true, false, true, Range(2, 3), 1)
    s.controller.accepted()
    s.controller.report()
    assertEquals(emptyList<SnippetEvent?>(), s.sent)
    s.listens = true
    s.controller.report()
    assertEquals(listOf(SnippetEvent(Range(2, 3), hasPrevious = false, last = true)), s.sent)
    s.controller.reset()
    s.controller.report()
    s.controller.report()
    assertEquals(listOf(null), s.sent.drop(1))
  }

  @Test
  fun theStopsAreReadOnceForEachChange() {
    val core = EditorCore("")
    core.acceptSnippet("f(\${1:a}, \$1, \${2:b})\$0")
    val controller = SnippetController(
      object : SnippetController.Source {
        override val state get() = core.snippets.state
        override val stops get() = core.snippets.stops
      },
    ) { null }
    controller.accepted()
    val first = controller.stops
    assertEquals(listOf(Range(2, 3), Range(5, 6), Range(8, 9), Range(10, 10)), first.map { it.range })
    assertEquals(listOf(true, false, false, false), first.map { it.current })
    assertSame(first, controller.stops)
    core.selectText("a", 2)
    controller.touch()
    assertEquals(listOf(false, true, false, false), controller.stops.map { it.current })
  }

  private companion object {
    val NONE = SnippetState(false, false, false, Range(0, 0), 0)
  }
}

package me.sectiontn.codepad.input

import java.io.File
import me.sectiontn.codepad.core.CompletionConfig
import me.sectiontn.codepad.view.CompletionHarness
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The suggestion list under the calls a keyboard makes, as EditorInputConnection hands them on. */
class ImeCompletionTest {
  private class Replay(file: String, config: CompletionConfig) {
    private val label = file.removeSuffix(".json")
    private val session = JSONObject(File(File(System.getProperty("codepad.imeDir") ?: "../tests/ime"), file).readText())
      .getJSONArray("sessions").getJSONObject(0)
    private val calls = ImeReplayTest(session, label)
    private val steps = session.getJSONArray("steps")
    val editor = CompletionHarness(session.getJSONObject("initial").getString("text"), config)
    private var next = 0

    val done: Boolean get() = next == steps.length()

    /** One call of the keyboard. True when it left no batch open. */
    fun step(): Boolean {
      val step = steps.getJSONObject(next++)
      val call = step.getString("call")
      val run = { calls.dispatch(editor.core, editor.ime, call, step.optJSONArray("args") ?: JSONArray(), "$label step $next ($call)") }
      if (call.endsWith("BatchEdit")) {
        run()
        editor.list.flush()
      } else {
        val types = call !in listOf("finishComposingText", "setComposingRegion", "setSelection")
        if (types) editor.list.fromKeyboardApp()
        editor.input(types) { run() }
      }
      return !editor.batching
    }

    /** Steps on until the text is [text] and the batch is over. */
    fun until(text: String) {
      while (!(step() && editor.core.document.text() == text)) check(!done) { "$label never got to $text" }
    }
  }

  private val names = CompletionConfig(enabled = true)

  @Test
  fun aComposedWordOpensTheListAtItsSecondLetter() {
    val replay = Replay("composed-word.json", names)
    replay.until("console c")
    assertNull(replay.editor.event())
    replay.until("console co")
    val list = replay.editor.event()
    assertEquals(listOf("console"), list?.rows?.map { it.label })
    assertEquals("no row is highlighted for a keyboard on the screen", -1, list?.selected)
    replay.until("console con ")
    assertEquals(false, replay.editor.event()?.open)
  }

  @Test
  fun acceptingWhileTheKeyboardComposesGivesTheWordOnce() {
    val replay = Replay("composed-word.json", names)
    replay.until("console con")
    val editor = replay.editor
    assertNotNull(editor.ime.composing)
    editor.input(typed = false) { assertTrue(editor.list.accept(-1) { editor.ime.finishComposingText() }) }
    assertEquals("console console", editor.core.document.text())
    assertNull(editor.ime.composing)
    assertFalse(editor.list.open)
    editor.input { editor.ime.commitText(" ", 1) }
    assertEquals("console console ", editor.core.document.text())
    editor.core.undo()
    editor.core.undo()
    assertEquals("one undo gives the typed letters back", "console con", editor.core.document.text())
    editor.core.undo()
    assertEquals("console ", editor.core.document.text())
  }

  // A pick from the keyboard's own row replaces part of the word and ends it, in one batch.
  @Test
  fun aPickFromTheKeyboardClosesTheList() {
    val replay = Replay("latin-on.json", CompletionConfig(enabled = true, builtIn = false, provider = true))
    val editor = replay.editor
    replay.until("he")
    editor.pass(100)
    editor.answer("hello", "help")
    assertEquals(true, editor.event()?.open)
    replay.until("helo")
    editor.event()
    val before = editor.syncs
    replay.until("hello ")
    assertEquals(1, editor.syncs - before)
    assertFalse(editor.list.open)
    assertFalse(editor.requests.size > 1)
  }

  @Test
  fun textTheKeyboardStillConvertsOpensNothing() {
    val replay = Replay("cjk.json", CompletionConfig(enabled = true, builtIn = false, provider = true, minLength = 1))
    replay.editor.converts = true
    while (!replay.done) {
      replay.step()
      replay.editor.pass(200)
      if (replay.editor.ime.composing != null) assertEquals(0, replay.editor.requests.size)
    }
  }

  @Test
  fun tellsAWordOfTheCodeFromTextStillBeingConverted() {
    var asked = 0
    var converts = false
    val text = ComposedText {
      asked++
      converts
    }
    assertFalse(text.suspends(null))
    assertEquals("a keyboard that composes nothing is not asked", 0, asked)
    for (word in listOf("n", "naïve", "max_9")) assertFalse(word, text.suspends(word))
    for (other in listOf("ni'hao", "a b")) assertTrue(other, text.suspends(other))
    assertEquals("once per composition", 1, asked)
    converts = true
    assertFalse(text.suspends(null))
    assertTrue(text.suspends("nihao"))
    assertEquals(2, asked)
  }

  @Test
  fun knowsTheLanguagesAKeyboardConvertsTo() {
    for (tag in listOf("ja", "ja-JP", "zh-Hans-CN", "zh_CN", "ko-KR", "yue-HK")) assertTrue(tag, ComposedText.converts(tag))
    for (tag in listOf("", "en-US", "fr", "kok-IN", "zha")) assertFalse(tag, ComposedText.converts(tag))
  }
}

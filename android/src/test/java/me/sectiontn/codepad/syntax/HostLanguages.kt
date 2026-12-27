package me.sectiontn.codepad.syntax

import java.io.File
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import me.sectiontn.codepad.core.Document
import me.sectiontn.codepad.core.EditorCore

/** Registers generated languages with the registry from the host library plus the generated query files. */
object HostLanguages {
  private val languagesDir: File
    get() = File(System.getProperty("codepad.vectorsDir")!!).resolveSibling("../languages")

  // The example app's custom packages, written by the language command.
  private val modulesDir: File
    get() = File(System.getProperty("codepad.vectorsDir")!!).resolveSibling("../example/modules")

  private fun packageDir(id: String): File = languagesDir.resolve(id).takeIf { it.isDirectory } ?: modulesDir.resolve(id)

  fun javascript(): LoadedLanguage = load("javascript", "javascript")

  /** Registers <package>/queries/<grammar> under the grammar name and resolves it. */
  fun load(id: String, grammar: String): LoadedLanguage {
    val pointer = HostLib.language(grammar)
    val dir = packageDir(id).resolve("queries/$grammar")
    LanguageRegistry.register(object : LanguageProvider {
      override val id = grammar
      override val languagePointer = pointer
      override val highlights = dir.resolve("highlights.scm").readText()
      override val injections = dir.resolve("injections.scm").takeIf { it.exists() }?.readText() ?: ""
      override val indents = dir.resolve("indents.scm").takeIf { it.exists() }?.readText()
      override val indentTriggers = dir.resolve("indent-triggers.txt").takeIf { it.exists() }?.readText()
      override val completions = dir.resolve("completions.txt").takeIf { it.exists() }?.readText()
    })
    return LanguageRegistry.resolve(grammar) ?: error("$grammar did not load")
  }

  /** Every (package folder, grammar name) with a highlights query in languages and example/modules, sorted. */
  fun packages(): List<Pair<String, String>> {
    val packages = listOf(languagesDir, modulesDir).flatMap { root ->
      root.listFiles { f -> f.isDirectory && f.name != "generator" && !f.name.startsWith(".") }?.toList() ?: emptyList()
    }
    return packages.sortedBy { it.name }.flatMap { pkg ->
      val queries = pkg.resolve("queries").listFiles { f -> f.resolve("highlights.scm").exists() } ?: emptyArray()
      queries.sortedBy { it.name }.map { pkg.name to it.name }
    }
  }
}

/** The core's test hooks, which only the host library has. */
object HostHooks {
  /** Microseconds a key may parse for: 0 for no limit, -1 for none, Long.MIN_VALUE for the default. */
  @JvmStatic external fun setIndentCap(micros: Long)
}

/** A parse engine on a core whose posts wait for settle, so the core only changes on the test's thread. */
class TestEngine(private val core: EditorCore, grammar: String) : AutoCloseable {
  private val posts = LinkedBlockingQueue<Runnable>()
  /** The last snapshot that landed, open until the next one. */
  var latest: Snapshot? = null
    private set
  private val engine = SyntaxEngine(postToMain = { posts.add(it) }, onSnapshot = {
    latest?.close()
    latest = it
  })

  init {
    loadAll
    engine.attach(core)
    engine.setLanguage(grammar)
  }

  /** Runs the worker and delivers its posts until the current text's snapshot landed and the worker is idle. */
  fun settle() {
    val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
    while (latest?.revision != core.document.revision) {
      check(System.nanoTime() < deadline) { "the text never parsed" }
      turn()
    }
    // The pass that sent the snapshot may still run. The indents query and the names come in the turns it queues.
    repeat(2) { turn() }
  }

  private fun turn() {
    engine.executor.submit {}.get()
    while (true) (posts.poll() ?: break).run()
  }

  override fun close() {
    latest?.close()
    latest = null
    engine.close()
    // The final post stops the worker, so there is no turn left to wait for.
    while (!engine.executor.isShutdown) posts.poll(10, TimeUnit.SECONDS)?.run() ?: error("the engine never closed")
  }

  private companion object {
    // Every package once, so injected languages resolve.
    val loadAll: Unit by lazy { for ((id, grammar) in HostLanguages.packages()) HostLanguages.load(id, grammar) }
  }
}

/** The whole text parsed by an engine, injections included. */
fun parseSnapshot(lang: LoadedLanguage, text: String): Pair<Snapshot, Document> =
  parseCore(lang, text).let { (snapshot, core) -> snapshot to core.document }

/** [parseSnapshot] with the core that holds the text, for calls that take a snapshot. */
fun parseCore(lang: LoadedLanguage, text: String): Pair<Snapshot, EditorCore> {
  val core = EditorCore(text)
  val snapshots = LinkedBlockingQueue<Snapshot>()
  val engine = SyntaxEngine(postToMain = { it.run() }, onSnapshot = { snapshots.add(it) })
  try {
    engine.setLanguage(lang.id)
    engine.attach(core)
    while (true) {
      val s = checkNotNull(snapshots.poll(10, TimeUnit.SECONDS)) { "${lang.id} never parsed" }
      if (s.revision == core.document.revision && s.length == text.length) return s to core
      s.close()
    }
  } finally {
    engine.close()
  }
}

/** True when one of the unit pairs meets the line [start, end], the painter's rule for a dirty line. */
fun meetsLine(changed: IntArray, start: Int, end: Int): Boolean {
  var i = 0
  while (i + 1 < changed.size) {
    if (changed[i] <= end && maxOf(changed[i], changed[i + 1] - 1) >= start) return true
    i += 2
  }
  return false
}

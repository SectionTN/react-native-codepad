import CodepadCore
import Foundation

@testable import Codepad

/// A provider built from a host grammar and the generated query files, the twin of the Kotlin HostLanguages.
final class HostProvider: NSObject, CPLanguageProvider {
  let id: String
  let languagePointer: UnsafeRawPointer
  let highlights: String
  let injections: String
  let indents: String
  let indentTriggers: String
  let completions: String

  init(id: String, pointer: OpaquePointer, highlights: String, injections: String, indents: String = "",
       indentTriggers: String = "", completions: String = "") {
    self.id = id
    languagePointer = UnsafeRawPointer(pointer)
    self.highlights = highlights
    self.injections = injections
    self.indents = indents
    self.indentTriggers = indentTriggers
    self.completions = completions
  }
}

enum HostLanguages {
  static let languagesDir = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .appendingPathComponent("languages")

  // The example app's custom packages, written by the language command.
  static let modulesDir = languagesDir.deletingLastPathComponent()
    .appendingPathComponent("example").appendingPathComponent("modules")

  private static func packageDir(_ id: String) -> URL {
    let ours = languagesDir.appendingPathComponent(id)
    return FileManager.default.fileExists(atPath: ours.path) ? ours : modulesDir.appendingPathComponent(id)
  }

  static func javascript() -> LoadedLanguage {
    load("javascript", "javascript")
  }

  /// Registers <package>/queries/<grammar> under the grammar name and resolves it.
  @discardableResult
  static func load(_ id: String, _ grammar: String) -> LoadedLanguage {
    let dir = packageDir(id).appendingPathComponent("queries").appendingPathComponent(grammar)
    guard let pointer = HostGrammars.language(named: grammar),
      let highlights = try? String(contentsOf: dir.appendingPathComponent("highlights.scm"), encoding: .utf8)
    else { fatalError("\(grammar) is not in the host grammars or has no highlights query") }
    func read(_ name: String) -> String { (try? String(contentsOf: dir.appendingPathComponent(name), encoding: .utf8)) ?? "" }
    LanguageRegistry.register(
      HostProvider(
        id: grammar, pointer: pointer, highlights: highlights, injections: read("injections.scm"),
        indents: read("indents.scm"), indentTriggers: read("indent-triggers.txt"),
        completions: read("completions.txt")))
    guard let loaded = LanguageRegistry.resolve(grammar) else { fatalError("\(grammar) did not load") }
    return loaded
  }

  /// The package's query files for the C API, the absent ones left out.
  static func queries(_ id: String, _ grammar: String) -> [(kind: Int, text: String)] {
    let dir = packageDir(id).appendingPathComponent("queries").appendingPathComponent(grammar)
    let files = [
      (CP_QUERY_HIGHLIGHTS, "highlights.scm"), (CP_QUERY_INJECTIONS, "injections.scm"),
      (CP_QUERY_INDENTS, "indents.scm"), (CP_QUERY_INDENT_TRIGGERS, "indent-triggers.txt"),
      (CP_QUERY_COMPLETIONS, "completions.txt"),
    ]
    return files.compactMap { kind, name in
      (try? String(contentsOf: dir.appendingPathComponent(name), encoding: .utf8)).map { (kind, $0) }
    }
  }

  /// Loads a package's grammar straight through the C API, failing the test run on an error.
  static func loadCore(_ id: String, _ grammar: String) -> OpaquePointer {
    var error = [CChar](repeating: 0, count: 512)
    let pointer = UnsafeRawPointer(HostGrammars.language(named: grammar)!)
    let language = withQueries(queries(id, grammar)) { list, count in
      cp_language_load(grammar, pointer, list, count, &error, 512)
    }
    guard let language else { fatalError(String(cString: error)) }
    return language
  }

  /// Every (package folder, grammar name) with a highlights query in languages and example/modules, sorted.
  static func packages() -> [(id: String, grammar: String)] {
    let fm = FileManager.default
    var out: [(id: String, grammar: String)] = []
    let ids = [languagesDir, modulesDir].flatMap { (try? fm.contentsOfDirectory(atPath: $0.path)) ?? [] }
    for id in ids.sorted() {
      if id == "generator" || id == "host" || id.hasPrefix(".") { continue }
      let queries = packageDir(id).appendingPathComponent("queries")
      for grammar in ((try? fm.contentsOfDirectory(atPath: queries.path)) ?? []).sorted() {
        if fm.fileExists(atPath: queries.appendingPathComponent(grammar).appendingPathComponent("highlights.scm").path) {
          out.append((id, grammar))
        }
      }
    }
    return out
  }
}

/// Collects the snapshots an engine publishes from its queue; tests take them with a timeout.
final class SnapshotQueue: @unchecked Sendable {
  private let lock = NSLock()
  private var items: [Snapshot] = []
  private let available = DispatchSemaphore(value: 0)

  func add(_ snapshot: Snapshot) {
    lock.withLock { items.append(snapshot) }
    available.signal()
  }

  func take(_ timeout: TimeInterval = 5) -> Snapshot? {
    guard available.wait(timeout: .now() + timeout) == .success else { return nil }
    return lock.withLock { items.removeFirst() }
  }

  /// Skips the empty document snapshot setLanguage can publish before the attached text lands.
  func takeParsed(_ timeout: TimeInterval = 5) -> Snapshot? {
    while let s = take(timeout) {
      if s.length > 0 { return s }
    }
    return nil
  }

  func takeRevision(_ revision: Int, _ timeout: TimeInterval = 5) -> Snapshot? {
    while let s = take(timeout) {
      if s.revision == revision { return s }
    }
    return nil
  }
}

func styleAt(_ spans: [Int], _ column: Int) -> String? {
  var i = 0
  while i < spans.count {
    if column >= spans[i] && column < spans[i + 1] { return StyleTable.name(spans[i + 2]) }
    i += 3
  }
  return nil
}

/// The whole text parsed by an engine, injections included.
func parseSnapshot(_ lang: LoadedLanguage, _ text: String) -> (Snapshot, Document) {
  let core = EditorCore(text)
  let doc = core.document
  let q = SnapshotQueue()
  let engine = SyntaxEngine(postToMain: { $0() }, onSnapshot: { q.add($0) })
  defer { engine.close() }
  engine.setLanguage(lang.id)
  engine.attach(core)
  while let s = q.take(10) {
    if s.revision == doc.revision && s.length == text.utf16.count { return (s, doc) }
  }
  fatalError("parse failed")
}

/// True when one of the unit pairs meets the line [start, end], the painter's rule for a dirty line.
func meetsLine(_ changed: [Int], _ start: Int, _ end: Int) -> Bool {
  var i = 0
  while i + 1 < changed.count {
    if changed[i] <= end && max(changed[i], changed[i + 1] - 1) >= start { return true }
    i += 2
  }
  return false
}

/// Calls body with the queries as C structs whose texts stay alive for the call.
func withQueries<R>(_ queries: [(kind: Int, text: String)], _ body: (UnsafePointer<cp_query>?, UInt32) -> R) -> R {
  let copies = queries.map { (kind: Int32($0.kind), text: strdup($0.text)!, length: UInt32($0.text.utf8.count)) }
  defer { copies.forEach { free($0.text) } }
  let structs = copies.map { cp_query(kind: $0.kind, text: UnsafePointer($0.text), length: $0.length) }
  return structs.withUnsafeBufferPointer { body($0.baseAddress, UInt32($0.count)) }
}

/// A parse engine on a core whose posts wait for settle, so the core only changes on the test's thread.
final class TestEngine: @unchecked Sendable {
  private let lock = NSLock()
  private var posts: [@Sendable () -> Void] = []
  /// The last snapshot that landed. An older one is freed when it is replaced.
  private(set) var latest: Snapshot?
  private let core: EditorCore
  private var engine: SyntaxEngine!

  // Every package once per process, so injected languages resolve.
  private static let loaded: Void = { for (id, grammar) in HostLanguages.packages() { HostLanguages.load(id, grammar) } }()

  init(_ core: EditorCore, _ grammar: String) {
    _ = Self.loaded
    self.core = core
    engine = SyntaxEngine(
      postToMain: { [weak self] work in self?.lock.withLock { self?.posts.append(work) } },
      onSnapshot: { [weak self] in self?.latest = $0 })
    engine.attach(core)
    engine.setLanguage(grammar)
  }

  /// Runs the worker and delivers its posts until the current text's snapshot landed and the worker is idle.
  func settle() {
    let deadline = Date(timeIntervalSinceNow: 60)
    while latest?.revision != core.document.revision {
      precondition(Date() < deadline, "the text never parsed")
      engine.queue.sync {}
      deliver()
    }
    // The indents query compiles in the turn after the snapshot.
    engine.queue.sync {}
    deliver()
  }

  private func deliver() {
    while let work = lock.withLock({ posts.isEmpty ? nil : posts.removeFirst() }) { work() }
  }

  func close() {
    latest = nil
    engine.close()
    engine.queue.sync {}
    deliver()
  }
}

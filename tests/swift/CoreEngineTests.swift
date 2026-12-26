import CodepadCore
import Foundation
import XCTest

@testable import Codepad

/// A cp_host in Swift. Stepping runs work only when the test drains it; threaded uses real queues.
final class TestHost: @unchecked Sendable {
  typealias Work = (@convention(c) (UnsafeMutableRawPointer?) -> Void)?
  private struct Item {
    let work: Work
    let arg: UnsafeMutableRawPointer?
  }

  let threaded: Bool
  private let lock = NSLock()
  private var queued: [Item] = []
  private var posted: [Item] = []
  private var clock: Int64 = 0
  private let worker = DispatchQueue(label: "codepad.test.worker")
  private let main = DispatchQueue(label: "codepad.test.main")
  private var languages: [String: OpaquePointer] = [:]
  // Maps an injection name to a language id, as the platform registries apply their aliases.
  var canonical: @Sendable (String) -> String? = { $0 }
  private var snapshots: [OpaquePointer] = []
  private var warned: [String] = []
  var warnings: [String] { lock.withLock { warned } }
  private var finals = 0
  var finalPosts: Int { lock.withLock { finals } }
  private let delivered = DispatchSemaphore(value: 0)

  init(threaded: Bool) { self.threaded = threaded }

  // Runs an engine call that belongs on the main thread where this host runs its posts, as an app does.
  func onMain(_ body: () -> Void) {
    if threaded { main.sync(execute: body) } else { body() }
  }

  func register(_ id: String, _ language: OpaquePointer) { lock.withLock { languages[id] = language } }

  func host() -> cp_host {
    var h = cp_host()
    h.ctx = Unmanaged.passUnretained(self).toOpaque()
    h.schedule = { ctx, work, arg in TestHost.from(ctx).schedule(work, arg) }
    h.post_main = { ctx, work, arg in TestHost.from(ctx).post(work, arg) }
    h.now_micros = { ctx in TestHost.from(ctx).now() }
    h.resolve = { ctx, id in TestHost.from(ctx).resolve(id) }
    h.warn = { ctx, message in
      let host = TestHost.from(ctx)
      host.lock.withLock { host.warned.append(String(cString: message!)) }
    }
    return h
  }

  static func from(_ ctx: UnsafeMutableRawPointer?) -> TestHost { Unmanaged<TestHost>.fromOpaque(ctx!).takeUnretainedValue() }

  static let onSnapshot: @convention(c) (UnsafeMutableRawPointer?, OpaquePointer?) -> Void = { ctx, snapshot in
    let host = TestHost.from(ctx)
    host.lock.withLock {
      if let snapshot { host.snapshots.append(snapshot) } else { host.finals += 1 }
    }
    host.delivered.signal()
  }

  private func schedule(_ work: Work, _ arg: UnsafeMutableRawPointer?) {
    if threaded { worker.async { work?(arg) } } else { lock.withLock { queued.append(Item(work: work, arg: arg)) } }
  }

  private func post(_ work: Work, _ arg: UnsafeMutableRawPointer?) {
    if threaded { main.async { work?(arg) } } else { lock.withLock { posted.append(Item(work: work, arg: arg)) } }
  }

  // Every read moves the clock, so a budget runs out after a few progress checks.
  private func now() -> Int64 { lock.withLock { clock += 10; return clock } }

  private func resolve(_ id: UnsafePointer<CChar>?) -> OpaquePointer? {
    let name = String(cString: id!)
    guard let id = canonical(name) else { return nil }
    return lock.withLock { languages[id] }
  }

  /// Runs queued work one item at a time until none is left, returning how many items ran.
  @discardableResult
  func drain() -> Int {
    var ran = 0
    while let item = lock.withLock({ queued.isEmpty ? nil : queued.removeFirst() }) {
      item.work?(item.arg)
      ran += 1
    }
    return ran
  }

  /// Runs one queued item, false when none is left.
  func step() -> Bool {
    guard let item = lock.withLock({ queued.isEmpty ? nil : queued.removeFirst() }) else { return false }
    item.work?(item.arg)
    return true
  }

  func pump() {
    while let item = lock.withLock({ posted.isEmpty ? nil : posted.removeFirst() }) { item.work?(item.arg) }
  }

  func takeSnapshots() -> [OpaquePointer] { lock.withLock { defer { snapshots = [] }; return snapshots } }

  /// Threaded host only: waits for the next delivery on the main queue.
  func waitDelivery(_ timeout: TimeInterval = 10) -> Bool { delivered.wait(timeout: .now() + timeout) == .success }
}

final class CoreEngineTests: XCTestCase {
  private static func load(_ grammar: String) -> OpaquePointer {
    HostLanguages.loadCore(HostLanguages.packages().first { $0.grammar == grammar }!.id, grammar)
  }

  // Loaded languages are immutable and live for the process.
  nonisolated(unsafe) private static let javascript = load("javascript")
  nonisolated(unsafe) private static let json = load("json")
  nonisolated(unsafe) private static let python = load("python")
  nonisolated(unsafe) private static let markdown = load("markdown")
  nonisolated(unsafe) private static let php = load("php")

  private func info(_ s: OpaquePointer) -> cp_snapshot_info {
    var out = cp_snapshot_info()
    cp_snapshot_info_get(s, &out)
    return out
  }

  private func languageId(_ s: OpaquePointer) -> String { String(cString: cp_language_id(cp_snapshot_language(s))) }

  private var editors: [OpaquePointer] = []

  override func tearDown() {
    for editor in editors { cp_editor_free(editor) }
    editors.removeAll()
    super.tearDown()
  }

  /// A document with the text, attached to the engine and freed in tearDown.
  @discardableResult
  private func attach(_ engine: OpaquePointer, _ text: String) -> OpaquePointer {
    let units = Array(text.utf16)
    var host = cp_editor_host()
    let editor = cp_editor_new(&host, units, UInt32(units.count))!
    cp_editor_attach(editor, engine)
    editors.append(editor)
    return editor
  }

  /// An insert through the editor: the core computes the points and the next revision.
  private func insert(_ editor: OpaquePointer, at start: Int, _ text: String) {
    let units = Array(text.utf16)
    cp_editor_replace(editor, UInt32(start), UInt32(start), units, UInt32(units.count), Int32(CP_ORIGIN_API), 0, 0)
  }

  private func engine(_ host: TestHost, budget: Int64 = 50_000) -> OpaquePointer {
    var h = host.host()
    return cp_engine_new(&h, budget, TestHost.onSnapshot)!
  }

  func testPublishesSnapshotsForTextAndEdits() {
    let host = TestHost(threaded: false)
    let engine = engine(host)
    cp_engine_set_language(engine, Self.javascript)
    let editor = attach(engine, "let a = 1;")
    host.drain()
    host.pump()
    let first = host.takeSnapshots().last!
    XCTAssertEqual(info(first).revision, 0)
    XCTAssertEqual(cp_snapshot_length(first), 10)
    XCTAssertEqual(languageId(first), "javascript")
    insert(editor, at: 4, "bc")
    host.drain()
    host.pump()
    let second = host.takeSnapshots()
    XCTAssertEqual(second.count, 1)
    XCTAssertEqual(info(second[0]).revision, 1)
    XCTAssertEqual(cp_snapshot_length(second[0]), 12)
    cp_engine_release(engine, first)
    cp_engine_release(engine, second[0])
    cp_engine_close(engine)
    host.drain()
    host.pump()
    XCTAssertEqual(host.finalPosts, 1)
  }

  func testBurstsOfEditsCoalesceIntoTheLatestRevision() {
    let host = TestHost(threaded: false)
    let engine = engine(host)
    cp_engine_set_language(engine, Self.javascript)
    let editor = attach(engine, "")
    host.drain()
    host.pump()
    for s in host.takeSnapshots() { cp_engine_release(engine, s) }
    for i in 0..<200 { insert(editor, at: i, "x") }
    host.drain()
    host.pump()
    let burst = host.takeSnapshots()
    XCTAssertEqual(burst.count, 1)
    XCTAssertEqual(info(burst[0]).revision, 200)
    XCTAssertEqual(cp_snapshot_length(burst[0]), 200)
    cp_engine_release(engine, burst[0])
    cp_engine_close(engine)
    host.drain()
    host.pump()
  }

  func testEditsBetweenEveryBudgetSliceStillPublish() {
    let host = TestHost(threaded: false)
    let engine = engine(host, budget: 30)
    let text = String(repeating: "let value = call(a, b, [1, 2, 3]);\n", count: 2000)
    cp_engine_set_language(engine, Self.javascript)
    let editor = attach(engine, text)
    var revision: Int32 = 0
    var offset = text.utf16.count
    // An edit lands after every slice, so the parse only ever finishes on the text it froze.
    for _ in 0..<5 where host.step() {
      revision += 1
      insert(editor, at: offset, "x")
      offset += 1
    }
    host.drain()
    host.pump()
    let all = host.takeSnapshots()
    XCTAssertFalse(all.isEmpty)
    XCTAssertEqual(info(all.last!).revision, revision)
    XCTAssertEqual(cp_snapshot_length(all.last!), UInt32(offset))
    for s in all { cp_engine_release(engine, s) }
    cp_engine_close(engine)
    host.drain()
    host.pump()
  }

  func testSnapshotAfterLanguageSwitchCarriesOldLanguage() {
    let host = TestHost(threaded: false)
    let engine = engine(host)
    cp_engine_set_language(engine, Self.javascript)
    attach(engine, "[1, 2]")
    _ = host.step()
    _ = host.step()
    cp_engine_set_language(engine, Self.json)
    host.drain()
    host.pump()
    let all = host.takeSnapshots()
    XCTAssertEqual(all.map { languageId($0) }, ["javascript", "json"])
    for s in all { cp_engine_release(engine, s) }
    cp_engine_close(engine)
    host.drain()
    host.pump()
  }

  func testCloseDuringSplitParseRunsNothingAfter() {
    let host = TestHost(threaded: false)
    let engine = engine(host, budget: 1)
    cp_engine_set_language(engine, Self.javascript)
    attach(engine, String(repeating: "let a = [1, 2, 3];\n", count: 100_000))
    _ = host.step()
    _ = host.step()
    cp_engine_close(engine)
    // The slice queued before close may queue one more before the close runs. After it nothing parses,
    // where an engine ignoring close would run hundreds of 1 µs slices over this text.
    XCTAssertLessThanOrEqual(host.drain(), 3)
    host.pump()
    XCTAssertTrue(host.takeSnapshots().isEmpty)
    XCTAssertEqual(host.finalPosts, 1)
  }

  func testLanguageSwitchRaceThreaded() {
    let host = TestHost(threaded: true)
    let engine = engine(host)
    cp_engine_set_language(engine, Self.javascript)
    attach(engine, String(repeating: "let a = [1, 2];\n", count: 5000))
    cp_engine_set_language(engine, Self.json)
    cp_engine_set_language(engine, Self.javascript)
    while host.waitDelivery(2) {
      for s in host.takeSnapshots() { cp_engine_release(engine, s) }
    }
    host.onMain { cp_engine_close(engine) }
    XCTAssertTrue(host.waitDelivery())
    for s in host.takeSnapshots() { cp_engine_release(nil, s) }
    XCTAssertEqual(host.finalPosts, 1)
  }

  func testCloseRaceThreaded() {
    let host = TestHost(threaded: true)
    let engine = engine(host, budget: 50)
    cp_engine_set_language(engine, Self.javascript)
    attach(engine, String(repeating: "let a = [1, 2, 3];\n", count: 50_000))
    host.onMain { cp_engine_close(engine) }
    while host.waitDelivery() {
      if host.finalPosts == 1 { break }
    }
    XCTAssertEqual(host.finalPosts, 1)
    for s in host.takeSnapshots() { cp_engine_release(nil, s) }
  }

  // MARK: The indent catch-up tree

  private func indentTree(_ editor: OpaquePointer, _ offset: Int, cap: Int64 = 0) -> String {
    let length = cp_test_indent_tree(editor, UInt32(offset), cap, nil, 0)
    var buffer = [CChar](repeating: 0, count: Int(length) + 1)
    _ = cp_test_indent_tree(editor, UInt32(offset), cap, &buffer, UInt32(buffer.count))
    return String(cString: buffer)
  }

  private func treeString(_ snapshot: OpaquePointer) -> String {
    let length = cp_test_tree_string(snapshot, nil, 0)
    var buffer = [CChar](repeating: 0, count: Int(length) + 1)
    _ = cp_test_tree_string(snapshot, &buffer, UInt32(buffer.count))
    return String(cString: buffer)
  }

  private func settle(_ host: TestHost, _ engine: OpaquePointer) -> OpaquePointer? {
    host.drain()
    host.pump()
    let all = host.takeSnapshots()
    for s in all.dropLast() { cp_engine_release(engine, s) }
    return all.last
  }

  private func finish(_ host: TestHost, _ engine: OpaquePointer, _ snapshots: [OpaquePointer?]) {
    for s in snapshots.compactMap({ $0 }) { cp_engine_release(engine, s) }
    cp_engine_close(engine)
    host.drain()
    host.pump()
  }

  func testIndentTreeCatchesUpWithEditsSinceTheSnapshot() {
    let host = TestHost(threaded: false)
    let engine = engine(host)
    cp_engine_set_language(engine, Self.javascript)
    let editor = attach(engine, "function f() {}")
    let first = settle(host, engine)
    insert(editor, at: 14, "\n  return 1;")
    insert(editor, at: 9, "x")
    let caught = indentTree(editor, 0)
    let fresh = settle(host, engine)!
    XCTAssertEqual(info(fresh).revision, 2)
    XCTAssertEqual(caught, "javascript " + treeString(fresh))
    finish(host, engine, [first, fresh])
  }

  // Compiling Swift's indents query takes as long as its highlights, so the first colors never wait for it.
  func testTheIndentsQueryCompilesAfterTheFirstSnapshot() {
    let host = TestHost(threaded: false)
    let engine = engine(host)
    cp_engine_set_language(engine, Self.load("javascript"))
    let editor = attach(engine, "function f() {}")
    var first: OpaquePointer?
    while first == nil, host.step() {
      host.pump()
      first = host.takeSnapshots().first
    }
    XCTAssertNotNil(first)
    XCTAssertEqual(indentTree(editor, 0), "")
    host.drain()
    XCTAssertTrue(indentTree(editor, 0).hasPrefix("javascript "))
    finish(host, engine, [first])
  }

  func testABrokenIndentsQueryIsReportedOnceAndKeepsTheHighlights() {
    let host = TestHost(threaded: false)
    let engine = engine(host)
    var error = [CChar](repeating: 0, count: 512)
    let grammar = UnsafeRawPointer(HostGrammars.language(named: "javascript")!)
    let broken = withQueries([
      (CP_QUERY_HIGHLIGHTS, "(identifier) @variable"), (CP_QUERY_INDENTS, "(no_such_node) @indent.begin"),
    ]) { list, count in cp_language_load("javascript", grammar, list, count, &error, 512) }
    cp_engine_set_language(engine, broken)
    let editor = attach(engine, "let a = 1;")
    let first = settle(host, engine)
    insert(editor, at: 0, " ")
    let second = settle(host, engine)
    XCTAssertEqual(host.warnings.count, 1)
    XCTAssertTrue(host.warnings.first?.hasPrefix("javascript indents") == true, "\(host.warnings)")
    XCTAssertEqual(indentTree(editor, 0), "")
    finish(host, engine, [first, second])
  }

  func testIndentTreeIsEmptyBeforeTheFirstSnapshot() {
    let host = TestHost(threaded: false)
    let engine = engine(host)
    cp_engine_set_language(engine, Self.javascript)
    let editor = attach(engine, "let a = 1;")
    XCTAssertEqual(indentTree(editor, 0), "")
    finish(host, engine, [settle(host, engine)])
  }

  func testIndentTreeIsEmptyAfterALanguageSwitch() {
    let host = TestHost(threaded: false)
    let engine = engine(host)
    cp_engine_set_language(engine, Self.javascript)
    let editor = attach(engine, "[1, 2]")
    let first = settle(host, engine)
    cp_engine_set_language(engine, Self.json)
    insert(editor, at: 1, "0, ")
    XCTAssertEqual(indentTree(editor, 0), "")
    finish(host, engine, [first, settle(host, engine)])
  }

  func testIndentTreeRefusesASnapshotOfTheOldLanguage() {
    let host = TestHost(threaded: false)
    let engine = engine(host)
    cp_engine_set_language(engine, Self.javascript)
    let editor = attach(engine, "[1, 2]")
    host.drain()
    cp_engine_set_language(engine, Self.json)
    host.pump()
    let old = host.takeSnapshots()
    XCTAssertEqual(old.map { languageId($0) }, ["javascript"])
    XCTAssertEqual(indentTree(editor, 0), "")
    finish(host, engine, old + [settle(host, engine)])
  }

  func testIndentTreeIsEmptyWhenTheLogOverflows() {
    let host = TestHost(threaded: false)
    let engine = engine(host)
    cp_engine_set_language(engine, Self.javascript)
    let editor = attach(engine, "let a = 1;")
    let first = settle(host, engine)
    for i in 0..<257 { insert(editor, at: 10 + i, " ") }
    XCTAssertEqual(indentTree(editor, 0), "")
    let fresh = settle(host, engine)
    XCTAssertTrue(indentTree(editor, 0).hasPrefix("javascript "))
    finish(host, engine, [first, fresh])
  }

  func testIndentTreeOverItsCapIsEmpty() {
    let host = TestHost(threaded: false)
    let engine = engine(host)
    cp_engine_set_language(engine, Self.javascript)
    let editor = attach(engine, String(repeating: "let value = call(a, b, [1, 2, 3]);\n", count: 2000))
    let first = settle(host, engine)
    insert(editor, at: 0, String(repeating: "if (a) { b(); }\n", count: 300))
    XCTAssertEqual(indentTree(editor, 0, cap: 20), "")
    XCTAssertTrue(indentTree(editor, 0).hasPrefix("javascript "))
    finish(host, engine, [first, settle(host, engine)])
  }

  func testIndentTreeCatchesUpAnInjectedTree() {
    let host = TestHost(threaded: false)
    host.register("python", Self.python)
    let engine = engine(host)
    cp_engine_set_language(engine, Self.markdown)
    let text = "# t\n\n```python\ndef f():\n    pass\n```\n"
    let editor = attach(engine, text)
    let first = settle(host, engine)
    let fence = (text as NSString).range(of: "pass").location
    insert(editor, at: fence, "x = 1\n    ")
    let caught = indentTree(editor, fence)
    // The same content parsed on its own.
    let other = self.engine(host)
    cp_engine_set_language(other, Self.python)
    attach(other, "def f():\n    x = 1\n    pass\n")
    let alone = settle(host, other)!
    XCTAssertEqual(caught, "python " + treeString(alone))
    finish(host, other, [alone])
    finish(host, engine, [first, settle(host, engine)])
  }

  private func caught(
    _ language: OpaquePointer, _ text: String, edits: [(Int, String)] = [], at: String
  ) -> String {
    let host = TestHost(threaded: false)
    let engine = engine(host)
    cp_engine_set_language(engine, language)
    let editor = attach(engine, text)
    let first = settle(host, engine)
    for (offset, inserted) in edits { insert(editor, at: offset, inserted) }
    // A marker still finds its line after an edit above it.
    let moved = edits.reduce(0) { $0 + $1.1.utf16.count }
    let tree = indentTree(editor, (text as NSString).range(of: at).location + moved)
    finish(host, engine, [first, settle(host, engine)])
    return tree
  }

  private func count(_ needle: String, _ tree: String) -> Int { tree.components(separatedBy: needle).count - 1 }

  private func functions(_ count: Int) -> String {
    (0..<count).map { "function f\($0)() {\n  a();\n}\n" }.joined()
  }

  // A reparse costs a step per sibling, 15 ms for 16k functions, so the far ones stay out of it.
  func testIndentTreeLeavesFarSiblingsOut() {
    let tree = caught(Self.javascript, functions(1000), at: "function f500(")
    XCTAssertLessThan(count("(function_declaration", tree), 10)
    XCTAssertGreaterThan(count("(function_declaration", tree), 1)
    XCTAssertFalse(tree.contains("ERROR"), tree)
  }

  func testIndentTreeLeavesFarSiblingsOutOfANestedList() {
    let methods = (0..<1000).map { "  m\($0)() {\n    a();\n  }\n" }.joined()
    let tree = caught(Self.javascript, "class A {\n\(methods)}\n", at: "m500(")
    XCTAssertTrue(tree.hasPrefix("javascript (program (class_declaration name: (identifier) body: (class_body"), tree)
    XCTAssertLessThan(count("(method_definition", tree), 10)
    XCTAssertFalse(tree.contains("ERROR"), tree)
  }

  // Commas are siblings too: leaving one out without its item breaks the array.
  func testIndentTreeKeepsAListValidWithoutItsFarItems() {
    let items = (0..<1000).map { "  {\n    \"a\": \($0)\n  }" }.joined(separator: ",\n")
    let tree = caught(Self.json, "[\n\(items)\n]\n", at: "\"a\": 500")
    XCTAssertLessThan(count("(object", tree), 10)
    XCTAssertFalse(tree.contains("ERROR"), tree)
    XCTAssertFalse(tree.contains("MISSING"), tree)
  }

  // Lines that hold the end of one sibling and the start of the next cannot be cut between them.
  func testIndentTreeCutsOnlyBetweenWholeLines() {
    let joined = (0..<1000).map { "function f\($0)() {\n  a();\n} " }.joined()
    let tree = caught(Self.javascript, joined, at: "function f500(")
    XCTAssertEqual(count("(function_declaration", tree), 1000)
    XCTAssertFalse(tree.contains("ERROR"), tree)
  }

  func testIndentTreeKeepsAnEditFarFromTheLine() {
    let text = functions(1000)
    let far = (text as NSString).range(of: "function f400(").location
    let tree = caught(Self.javascript, text, edits: [(far, "class X {\n")], at: "function f500(")
    XCTAssertTrue(tree.contains("(class_declaration") || tree.contains("ERROR"), tree)
  }

  // The bracket that was never closed is a sibling of the lines it holds, however far above them. The tree has it closed.
  func testIndentTreeKeepsAnUnclosedOpenerAbove() {
    let calls = String(repeating: "  b();\n", count: 400)
    let tree = caught(Self.javascript, functions(400) + "foo(function () {\n" + calls + "  last();\n", at: "last()")
    XCTAssertTrue(tree.contains("(formal_parameters) body: (statement_block (expression_statement"), tree)
    XCTAssertLessThan(count("(function_declaration", tree), 10)
  }

  // Without its opening tag a PHP file reads as plain text.
  func testIndentTreeKeepsTheFirstSiblings() {
    let body = (0..<1000).map { "function f\($0)() {\n  a();\n}\n" }.joined()
    let tree = caught(Self.php, "<?php\n" + body, at: "function f500(")
    XCTAssertTrue(tree.contains("(function_definition"), tree)
    XCTAssertLessThan(count("(function_definition", tree), 10)
    XCTAssertFalse(tree.contains("ERROR"), tree)
  }
}

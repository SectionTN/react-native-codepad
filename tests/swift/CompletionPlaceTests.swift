import XCTest

@testable import Codepad

/// A new document or language whose parse is still to land, which the vectors cannot hold back.
final class CompletionPlaceTests: XCTestCase {
  private let snapshots = SnapshotQueue()
  private var engine: SyntaxEngine!

  override func setUp() {
    HostLanguages.load("javascript", "javascript")
    HostLanguages.load("python", "python")
    let snapshots = snapshots
    engine = SyntaxEngine(postToMain: { $0() }, onSnapshot: { snapshots.add($0) })
    engine.setLanguage("javascript")
  }

  override func tearDown() { engine.close() }

  /// Types the rest of return behind its first letter, with snapshot as the latest one.
  private func typesReturn(_ core: EditorCore, _ snapshot: Snapshot) -> CompletionState {
    core.completions.configure(CompletionConfig(enabled: true))
    core.setSelection(anchor: core.document.length, head: core.document.length)
    core.typeText("et")
    return core.completions.sync(snapshot, .typed)
  }

  // Both documents start at revision 0, so the word would be read as code and open the list in a comment.
  func testASnapshotOfTheDocumentBeforeIsNotRead() throws {
    engine.attach(EditorCore("a; r"))
    let old = try XCTUnwrap(snapshots.takeParsed())
    let core = EditorCore("// r")
    engine.attach(core)
    XCTAssertFalse(typesReturn(core, old).open)
    let new = try XCTUnwrap(snapshots.takeRevision(core.document.revision))
    XCTAssertFalse(core.completions.sync(new, []).open)
  }

  // The worker still holds the names of the document before, at offsets of another text.
  func testNamesAreThoseOfTheDocumentAttachedLast() throws {
    let old = EditorCore("wallet;\n")
    old.completions.configure(CompletionConfig(enabled: true))
    engine.attach(old)
    _ = old.completions.sync(try XCTUnwrap(snapshots.takeParsed()), [])
    let core = EditorCore("wagon;\n")
    core.completions.configure(CompletionConfig(enabled: true))
    engine.attach(core)
    core.setSelection(anchor: core.document.length, head: core.document.length)
    core.typeText("wa")
    let new = try XCTUnwrap(snapshots.takeRevision(core.document.revision))
    // The snapshot comes from inside the pass, and the names are read in the turn the pass queues at its end.
    for _ in 0..<2 { engine.queue.sync {} }
    let state = core.completions.sync(new, .typed)
    XCTAssertEqual(core.completions.rows(0, state.count).map(\.label), ["wagon"])
  }

  // Its comment would be code, and its words those of the language before.
  func testASnapshotOfTheLanguageBeforeIsNotRead() throws {
    let core = EditorCore("#  r")
    engine.attach(core)
    let old = try XCTUnwrap(snapshots.takeParsed())
    engine.setLanguage("python")
    XCTAssertFalse(typesReturn(core, old).open)
    let new = try XCTUnwrap(snapshots.takeRevision(core.document.revision))
    XCTAssertFalse(core.completions.sync(new, []).open)
  }
}

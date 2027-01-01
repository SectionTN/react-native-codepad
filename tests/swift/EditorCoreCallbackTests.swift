import XCTest

@testable import Codepad

/// A listener may edit again while the core is in the middle of a call.
final class EditorCoreCallbackTests: XCTestCase {
  // The edits of one accept that were still to do kept offsets from before the listener's edit.
  func testAnEditFromAChangeListenerMovesTheRestOfAnAccept() {
    let core = EditorCore("x\nc")
    core.completions.configure(CompletionConfig(enabled: true, builtIn: false, provider: true))
    core.setSelection(anchor: 3, head: 3)
    core.typeText("o")
    let request = core.completions.sync(nil, .typed).request
    // Console over the word, and A over the first unit of the text.
    let items: [Int32] = [7, -1, -1, -1, -1, 0, 0, -1, -1, 1, 0, 1, 1]
    XCTAssertTrue(core.completions.answer(request, items: items, text: "consoleA", incomplete: false))
    var first = true
    core.onChange = { [unowned core] _, _ in
      if !first { return }
      first = false
      core.replace(0, 0, "Q\n")
    }
    XCTAssertTrue(core.completions.accept())
    XCTAssertEqual(core.document.text(), "Q\nA\nconsole")
    XCTAssertEqual(core.selection, Selection(anchor: 11, head: 11))
    core.undo()
    XCTAssertEqual(core.document.text(), "x\nco")
  }

  // The core reports the selection before the change, so a selection listener that edits runs inside the outer edit.
  func testAnEditFromASelectionListenerLeavesTheOuterChange() {
    let edits: [(EditorCore) -> Void] = [{ $0.insertText("B") }, { $0.typeText("B") }, { $0.undo() }]
    for (i, edit) in edits.enumerated() {
      let core = EditorCore("x")
      core.replace(0, 1, "y")
      var edited = false
      core.onSelectionChange = { [unowned core] _ in
        if edited { return }
        edited = true
        edit(core)
      }
      let change = core.replace(0, 0, "A")
      XCTAssertTrue(edited)
      XCTAssertEqual([change.start, change.end], [0, 0], "edit \(i)")
      XCTAssertEqual(change.inserted, "A", "edit \(i)")
    }
  }

  func testAnEditWithSeveralChangesTellsOfItsTextOnce() {
    let core = EditorCore("a a a")
    var texts: [String] = []
    var changes = 0
    core.onChange = { _, _ in changes += 1 }
    core.onEdit = { [unowned core] changedText in if changedText { texts.append(core.document.text()) } }
    try? core.setSearch(SearchQuery(text: "a"))
    XCTAssertEqual(core.replaceAll("b"), 3)
    XCTAssertEqual(texts, ["b b b"])
    XCTAssertEqual(changes, 3)
    texts = []
    core.setSelection(anchor: 5, head: 5)
    core.accept("${1:i} $1 $1")
    XCTAssertEqual(texts.last, "b b i i i")
    XCTAssertEqual(texts.count, 1, "an accepted suggestion")
    texts = []
    core.typeText("j")
    core.undo()
    core.redo()
    XCTAssertEqual(texts, ["b b j j j", "b b i i i", "b b j j j"])
    texts = []
    core.edit {
      core.insertText("k")
      core.insertText("l")
    }
    core.setSelection(anchor: 0, head: 0)
    XCTAssertEqual(texts, ["b b jkl jkl jkl"])
  }

  // The text a listener makes of the edit is the one the app gets, and only once.
  func testAListenerThatEditsBelongsToTheEditItHearsOf() {
    let core = EditorCore("x")
    var texts: [String] = []
    core.onChange = { [unowned core] change, _ in
      if change.inserted == "a" { core.replace(0, 0, "b") }
    }
    core.onEdit = { [unowned core] changedText in if changedText { texts.append(core.document.text()) } }
    let change = core.replace(1, 1, "a")
    XCTAssertEqual(change.inserted, "a")
    XCTAssertEqual(texts, ["bxa"])
  }

  func testTheChangesOfABlockComeInTheirOrderThroughOneInsideOfIt() {
    let core = EditorCore("")
    var inner: [SidedChange] = []
    let all = core.changes {
      core.insertText("a")
      inner = core.changes { core.insertText("b") }
      core.insertText("c")
    }
    XCTAssertEqual(inner.map(\.change.inserted), ["b"])
    XCTAssertEqual(all.map(\.change.inserted), ["a", "b", "c"])
    core.insertText("d")
    XCTAssertEqual(all.map(\.change).moved(0), 3, "an insert at a place moves it")
  }

  // Afterwards a place right at a copy cannot be told apart.
  func testEachCopyKnowsItsSideOfTheCaret() {
    for (caret, sides) in [(0, [false, false, false]), (1, [false, true, false]), (2, [false, true, true])] {
      let core = EditorCore("")
      core.settings = EditorSettings(autoIndent: false, autoCloseBrackets: false)
      core.accept("${1:a}$1$1")
      core.setSelection(anchor: caret, head: caret + 1)
      let first = core.changes { core.typeText("b") }
      XCTAssertEqual(core.document.text(), "bbb")
      XCTAssertEqual(core.selection, Selection(anchor: caret + 1, head: caret + 1))
      XCTAssertEqual(first.map(\.beforeCaret).dropFirst().filter { $0 }.count, caret, "a letter over the stop at \(caret)")
      let second = core.changes { core.typeText("c") }
      XCTAssertEqual(second.count, 3)
      XCTAssertEqual(second.dropFirst().filter(\.beforeCaret).count, sides.filter { $0 }.count, "the next at \(caret)")
    }
  }
}

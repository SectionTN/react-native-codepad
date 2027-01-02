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
}

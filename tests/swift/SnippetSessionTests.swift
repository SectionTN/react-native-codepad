import CodepadCore
import XCTest

@testable import Codepad

/// The stops of an accepted suggestion under a composing keyboard, a listener that edits and texts too long to copy.
@MainActor
final class SnippetSessionTests: XCTestCase {
  /// The snippet goes in behind text.
  private func editor(_ snippet: String, in text: String = "") -> EditorCore {
    let core = EditorCore(text)
    core.setSelection(anchor: text.utf16.count, head: text.utf16.count)
    core.settings = EditorSettings(tabSize: 4, insertSpaces: true, autoIndent: false, autoCloseBrackets: false)
    core.accept(snippet)
    return core
  }

  private func ranges(_ core: EditorCore) -> [[Int]] {
    core.snippets.stops.map { [$0.range.start, $0.range.end] }
  }

  func testAComposedWordChangesTheCopiesBehindItAtOnce() {
    let core = editor("${1:i} $1")
    core.history.beginGroup()
    core.inputReplace(0, 1, "j")
    XCTAssertEqual(core.document.text(), "j j")
    core.inputReplace(1, 1, "k")
    XCTAssertEqual(core.document.text(), "jk jk")
    core.history.endGroup()
    core.undo()
    XCTAssertEqual(core.document.text(), "i i")
    XCTAssertEqual(ranges(core), [[0, 1], [2, 3], [3, 3]])
  }

  func testCopiesInFrontOfAComposedWordWaitForItsEnd() {
    let core = editor("${1:i} $1 $1")
    core.setSelection(anchor: 3, head: 3)
    core.history.beginGroup()
    core.inputReplace(3, 3, "j")
    core.setSelection(anchor: 4, head: 4)
    core.inputReplace(4, 4, "k")
    core.setSelection(anchor: 5, head: 5)
    // The offsets the keyboard counts on stay, and the copy behind follows.
    XCTAssertEqual(core.document.text(), "i ijk ijk")
    core.history.endGroup()
    XCTAssertEqual(core.document.text(), "ijk ijk ijk")
    XCTAssertEqual(core.selection, Selection(anchor: 7, head: 7))
    core.undo()
    XCTAssertEqual(core.document.text(), "i i i")
  }

  func testALetterThatIsNewerThanTheWaitingCopiesWins() {
    let core = editor("${1:i} $1 $1 end")
    core.setSelection(anchor: 3, head: 3)
    core.history.beginGroup()
    core.inputReplace(3, 3, "j")
    XCTAssertEqual(core.document.text(), "i ij ij end")
    core.onChange = { change, _ in
      if change.inserted == "k", change.start == 4 {
        core.setSelection(anchor: core.document.length, head: core.document.length)
      }
    }
    core.inputReplace(4, 4, "k")
    XCTAssertEqual(core.document.text(), "ijk ijk ijk end")
    core.history.endGroup()
  }

  func testACopyInFrontIsBroughtInLineWhenTheChangedStopIsTakenAway() {
    // Stop 1 lies in stop 2, so a letter in it changes stop 2 too, which has a copy on each side.
    let core = editor("$2;${1:i};${2:<$1>};$2")
    XCTAssertEqual(core.document.text(), "<i>;i;<i>;<i>")
    core.history.beginGroup()
    core.setSelection(anchor: 5, head: 5)
    core.inputReplace(5, 5, "j")
    XCTAssertEqual(core.document.text(), "<i>;ij;<ij>;<ij>")
    core.replace(7, 12, "")
    core.history.endGroup()
    XCTAssertEqual(core.document.text(), "<ij>;ij;<ij>")
  }

  func testACaretThatLeavesDuringACompositionBringsTheCopiesInLineFirst() {
    let core = editor("${1:i} $1 end")
    core.setSelection(anchor: 3, head: 3)
    core.history.beginGroup()
    core.inputReplace(3, 3, "jk")
    XCTAssertEqual(core.document.text(), "i ijk end")
    core.setSelection(anchor: 7, head: 7)
    XCTAssertEqual(core.document.text(), "ijk ijk end")
    // It stands in front of the same letter as before.
    XCTAssertEqual(core.selection, Selection(anchor: 9, head: 9))
    XCTAssertFalse(core.snippets.state.active)
    core.history.endGroup()
    core.undo()
    XCTAssertEqual(core.document.text(), "i i end")
  }

  func testMovingOnDuringACompositionBringsTheCopiesInLineFirst() {
    let core = editor("${1:i} $1 $2")
    core.setSelection(anchor: 3, head: 3)
    core.history.beginGroup()
    core.inputReplace(3, 3, "j")
    XCTAssertTrue(core.snippets.move(forward: true))
    XCTAssertEqual(core.document.text(), "ij ij ")
    XCTAssertEqual(core.selection, Selection(anchor: 6, head: 6))
    core.history.endGroup()
  }

  func testAWordWithCopiesUndoesAsOneChangeForEachPlace() {
    for typed in ["word", "\u{1F642}\u{E9}(", "a"] {
      let core = editor("${1:i} $1 ${2:$1}$1")
      core.typeText(typed)
      let text = core.document.text()
      var undone: [String] = []
      core.onChange = { change, _ in undone.append(change.removed) }
      core.undo()
      // The first letter went over the stop and is an undo step of its own.
      let left = typed.count == 1 ? "i" : String(typed.unicodeScalars.prefix(1))
      XCTAssertEqual(core.document.text(), "\(left) \(left) \(left)\(left)")
      XCTAssertLessThanOrEqual(undone.count, 4, typed)
      core.redo()
      XCTAssertEqual(core.document.text(), text)
    }
  }

  func testAnEditReturnsItsOwnChangeAndNotTheOneOfACopy() {
    let core = editor("${1:i} $1")
    let change = core.replace(0, 1, "jk")
    XCTAssertEqual([change.start, change.end], [0, 1])
    XCTAssertEqual(change.inserted, "jk")
    XCTAssertEqual(core.document.text(), "jk jk")
  }

  func testAnUndoBringsTheStopsBackWhenOneChangeOfSeveralCoversTheWholeInsert() {
    let core = editor("$1$1", in: "x ")
    core.history.beginGroup()
    core.inputReplace(0, 1, "y")
    // The letter and its copy are one change, and undo takes it back first.
    core.inputReplace(2, 2, "b")
    core.history.endGroup()
    XCTAssertEqual(core.document.text(), "y bb")
    XCTAssertEqual(ranges(core), [[2, 3], [3, 4], [4, 4]])
    core.undo()
    XCTAssertEqual(core.document.text(), "x ")
    XCTAssertEqual(ranges(core), [[2, 2], [2, 2], [2, 2]])
    core.redo()
    XCTAssertEqual(core.document.text(), "y bb")
    XCTAssertEqual(ranges(core), [[2, 3], [3, 4], [4, 4]])
  }

  func testAListenerThatEndsTheSnippetDuringARedoIsNotOverruled() {
    let core = editor("${1:a} $1", in: "x ")
    core.history.beginGroup()
    core.inputReplace(2, 3, "b")
    core.inputReplace(0, 1, "y")
    core.history.endGroup()
    core.undo()
    core.onChange = { _, _ in core.snippets.end() }
    core.redo()
    XCTAssertEqual(ranges(core), [])
  }

  func testNoChangeHoldsHalfAnEmoji() {
    // The first two share their first unit, the first and the last one their second.
    let core = editor("${1:\u{1F600}} $1")
    var halves = 0
    core.onChange = { change, _ in
      if (change.removed + change.inserted).contains("\u{FFFD}") { halves += 1 }
    }
    for emoji in ["\u{1F601}", "\u{1F600}", "\u{1FA00}"] {
      core.setSelection(anchor: 0, head: 2)
      core.typeText(emoji)
      XCTAssertEqual(core.document.text(), "\(emoji) \(emoji)")
    }
    XCTAssertEqual(halves, 0)
  }

  func testAComposedTextTooLongForTheCopiesOnBothSidesGoesIntoNone() {
    let core = editor("$1 $1 $1")
    core.setSelection(anchor: 1, head: 1)
    core.history.beginGroup()
    // Each of the two copies alone is below the 4,194,304 units one edit writes.
    core.inputReplace(1, 1, String(repeating: "a", count: 2_200_000))
    XCTAssertEqual(core.document.length, 2_200_002)
    XCTAssertFalse(core.snippets.state.active)
    core.history.endGroup()
    XCTAssertEqual(core.document.length, 2_200_002)
  }

  func testAListenerThatEditsBetweenTwoCopies() {
    let core = editor("${1:i} $1 $1")
    var edits = 0
    core.onChange = { change, _ in
      // The first copy that is written is the last one in the text.
      guard change.inserted == "j", change.start > 2, edits == 0 else { return }
      edits += 1
      core.replace(core.document.length, core.document.length, "#")
    }
    core.typeText("j")
    XCTAssertEqual(edits, 1)
    XCTAssertEqual(core.document.text(), "j j j#")
    XCTAssertEqual(ranges(core), [[0, 1], [2, 3], [4, 5], [5, 5]])
  }

  func testAListenerThatMovesTheCaretIntoACopyKeepsTheNewLetter() {
    for from in [0, 3] {
      let core = editor("${1:i} $1 $1")
      core.onChange = { change, _ in
        if change.inserted == "j", change.start >= from { core.setSelection(anchor: core.document.length, head: core.document.length) }
      }
      core.typeText("j")
      XCTAssertEqual(core.document.text(), "j j j")
      XCTAssertEqual(ranges(core), [[0, 1], [2, 3], [4, 5], [5, 5]])
    }
  }

  func testAnEditThatTakesTheCaretOutOfTheStopStillWritesTheCopies() {
    let core = editor("${1:ab}cd $1")
    core.setSelection(anchor: 2, head: 2)
    core.inputReplace(0, 4, "xcd")
    XCTAssertEqual(core.document.text(), "xcd x")
    XCTAssertEqual(core.selection, Selection(anchor: 3, head: 3))
    XCTAssertFalse(core.snippets.state.active)
    core.undo()
    XCTAssertEqual(core.document.text(), "abcd ab")
  }

  func testAGroupThatSetTextClosedHoldsNoCopiesBack() {
    let core = editor("${1:i} $1")
    core.history.beginGroup()
    core.setText("")
    core.accept("${1:i} $1")
    core.setSelection(anchor: 3, head: 3)
    core.typeText("j")
    XCTAssertEqual(core.document.text(), "ij ij")
  }

  func testAnAppEditThatTakesTheCurrentStopLeavesNoEndAsTheCurrentOne() {
    let core = editor("${0:a ${1:b} c}")
    XCTAssertEqual(core.snippets.state.range, TextRange(start: 2, end: 3))
    core.replace(1, 4, "")
    XCTAssertFalse(core.snippets.state.active)
  }

  func testASelectionStaysInTheTextWhenAListenerMakesItShorter() {
    let core = editor("${1:item} $1 end")
    core.setSelection(anchor: 9, head: 9)
    core.history.beginGroup()
    core.inputReplace(9, 9, "s")
    core.onChange = { _, _ in
      if core.document.length > 3 { core.replace(0, core.document.length, "x") }
    }
    core.setSelection(anchor: 13, head: 13)
    XCTAssertLessThanOrEqual(core.selection.head, core.document.length)
  }

  func testAListenerThatTakesTheChangedStopAwayBetweenTwoCopies() {
    let core = editor("${2:a${1:i}b}; $1 $1")
    core.onChange = { change, _ in
      // Right after the last copy, with the one in the middle still to do.
      if change.inserted == "j", change.start == 7 { core.replace(0, 3, "") }
    }
    core.typeText("j")
    XCTAssertEqual(core.document.text(), "; j j")
  }

  func testAListenerThatEndsItDuringTheCopies() {
    let core = editor("${1:i} $1 $1")
    core.onChange = { change, _ in
      if change.inserted == "j", change.start > 0 { core.setText("gone") }
    }
    core.typeText("j")
    XCTAssertEqual(core.document.text(), "gone")
    XCTAssertFalse(core.snippets.state.active)
  }

  func testAListenerThatNeverStopsEditingEndsTheSnippet() {
    let core = editor("${1:i} $1")
    var edits = 0
    core.onChange = { change, _ in
      // An edit for each copy, so there is always one more to write. A core without a limit stops at 500 and fails.
      guard change.start == 2, edits < 500 else { return }
      edits += 1
      core.replace(0, 1, edits % 2 == 0 ? "a" : "b")
    }
    core.typeText("j")
    XCTAssertGreaterThan(edits, 1)
    XCTAssertLessThan(edits, 500)
    XCTAssertFalse(core.snippets.state.active)
  }

  func testAnUndoInTheMiddleOfAComposedWordLeavesNoStopOutside() {
    let core = editor("${1:item} $1")
    core.typeText("longword")
    core.history.beginGroup()
    core.inputReplace(0, 8, "")
    XCTAssertEqual(core.document.text(), " ")
    // It takes back the typed word, while the text no longer has it.
    core.undo()
    let length = core.document.length
    XCTAssertTrue(core.snippets.stops.allSatisfy { $0.range.start >= 0 && $0.range.end <= length })
    core.history.endGroup()
  }

  func testAListenerThatEditsDuringAnUndoEndsTheSnippet() {
    // One that empties the text, and one that puts another word of the same length into the copy.
    for word in ["", "xxxx"] {
      let core = editor("${1:item} $1")
      core.typeText("j")
      var edits = 0
      core.onChange = { change, origin in
        guard origin == .undo, edits == 0 else { return }
        edits += 1
        XCTAssertEqual(change.start, 2)
        core.replace(word.isEmpty ? 0 : 2, core.document.length, word)
      }
      core.undo()
      XCTAssertEqual(edits, 1)
      XCTAssertEqual(core.document.text(), word.isEmpty ? "item" : "item xxxx")
      XCTAssertEqual(ranges(core), [])
    }
  }
}

extension EditorCore {
  /// Takes a suggestion with stops for the word at the caret, as a tap on its row does.
  func accept(_ snippet: String) {
    completions.configure(CompletionConfig(enabled: true, builtIn: false, provider: true))
    let id = completions.show(nil, []).request
    let word = completions.request(id)?.word ?? ""
    let insert = Int32(snippet.utf16.count)
    let filter = Int32(word.utf16.count)
    let item: [Int32] = [1, insert, -1, filter, -1, Int32(CP_COMPLETION_SNIPPET), 1, -1, -1, 0]
    XCTAssertTrue(completions.answer(id, items: item, text: "x" + snippet + word, incomplete: false))
    XCTAssertTrue(completions.accept())
  }
}

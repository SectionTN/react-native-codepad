import UIKit
import XCTest

@testable import Codepad

/// The placeholders of an accepted suggestion, in real windows with real frames.
@MainActor
final class SnippetTests: XCTestCase {
  private let loop = "for (let ${1:i} = 0; $1 < ${2:count}; $1++) {\n  $0\n}"
  private let function = "function ${1:aa}() {\n  one;\n  two;\n  return $1;\n}"

  // The last request of the editor on the screen. One that was there before can still send its own.
  private var request: CompletionRequest?
  private weak var shown: CodeEditorView?
  private var events: [SnippetEvent?] = []
  private var changes: [Change] = []
  private var texts: [String] = []

  private func open(
    _ display: CompletionDisplay = .auto, text: String = "", width: CGFloat = 390, height: CGFloat = 600
  ) -> CodeEditorView {
    let editor = launch(width: width, height: height)
    prepare(editor, display, text: text)
    return editor
  }

  private func prepare(_ editor: CodeEditorView, _ display: CompletionDisplay, text: String = "") {
    editor.setTheme(.withPopup)
    editor.setInitialText(text)
    editor.onSnippet = { [unowned self] in events.append($0) }
    editor.onChange = { [unowned self] change, _ in changes.append(change) }
    editor.onChangeText = { [unowned self] in texts.append($0) }
    // The index of an item counts in the rows that a listener got.
    editor.onCompletions = { _ in }
    shown = editor
    editor.onCompletionRequest = { [unowned self, unowned editor] request, _ in
      if editor === shown, let request { self.request = request }
    }
    complete(editor, display)
    editor.focus()
    editor.core.setSelection(anchor: text.utf16.count, head: text.utf16.count)
    editor.layoutIfNeeded()
  }

  private func complete(_ editor: CodeEditorView, _ display: CompletionDisplay, enabled: Bool = true) {
    let labels = CompletionLabels(
      loading: "Loading", empty: "Nothing", counts: (1...100).map { "\($0) words" },
      kinds: Array(repeating: "", count: 11), next: "Next", done: "Done")
    editor.setCompletions(
      CompletionConfig(enabled: enabled, builtIn: true, provider: true, display: display, labels: labels))
  }

  /// Opens the list at the caret with this item in it, by a finger or with the first row highlighted by `keys`.
  private func offer(
    _ editor: CodeEditorView, _ text: String, label: String = "fold", snippet: Bool = true, keys: Bool = false
  ) throws {
    request = nil
    editor.completions.onScreen = !keys
    let caret = editor.core.selection.head
    if !editor.core.selection.isEmpty { editor.core.setSelection(anchor: caret, head: caret) }
    editor.showCompletions()
    spin(until: { request != nil })
    let id = try XCTUnwrap(request).id
    let item: [Int32] = [Int32(label.utf16.count), Int32(text.utf16.count), -1, -1, -1, 9, snippet ? 1 : 0, -1, -1, 0]
    editor.completions.answer(id, items: item, text: label + text, incomplete: false)
    if keys && editor.completions.current.selected < 0 { _ = editor.listTakes(.down) }
    // A list that changed a moment ago passes the keys on, since they were meant for the one before.
    if keys { spin(until: { false }, timeout: 0.3) }
    editor.layoutIfNeeded()
  }

  /// Takes a suggestion at the caret, which selects its first stop.
  private func accept(_ editor: CodeEditorView, _ text: String, snippet: Bool = true) throws {
    try offer(editor, text, snippet: snippet)
    try take(editor)
    editor.layoutIfNeeded()
  }

  private func take(_ editor: CodeEditorView) throws {
    let index = (0..<editor.completions.current.count).first { editor.completions.row(at: $0)?.label == "fold" }
    XCTAssertTrue(editor.acceptCompletion(try XCTUnwrap(index)))
    changes = []
    texts = []
  }

  private func picked(_ editor: CodeEditorView) -> String {
    editor.core.document.text(editor.core.selection.min, editor.core.selection.max)
  }

  private func type(_ text: String, _ editor: CodeEditorView) {
    for letter in text { editor.textInput.insertText(String(letter)) }
    editor.layoutIfNeeded()
  }

  private func mark(_ text: String, _ editor: CodeEditorView) {
    editor.textInput.setMarkedText(text, selectedRange: NSRange(location: text.utf16.count, length: 0))
  }

  private func command(_ editor: CodeEditorView, _ input: String, _ flags: UIKeyModifierFlags = []) -> UIKeyCommand? {
    editor.textInput.keyCommands?.first { $0.input == input && $0.modifierFlags == flags }
  }

  private func press(_ editor: CodeEditorView, _ input: String, _ flags: UIKeyModifierFlags = []) throws {
    let command = try XCTUnwrap(command(editor, input, flags))
    _ = editor.textInput.perform(command.action, with: command)
    editor.layoutIfNeeded()
  }

  private func select(_ editor: CodeEditorView, last text: String) {
    let all = editor.core.document.text()
    let start = all.range(of: text, options: .backwards)!.lowerBound.utf16Offset(in: all)
    editor.core.setSelection(anchor: start, head: start + text.utf16.count)
  }

  /// The text the app has when it makes each change it heard of in `from`.
  private func rebuilt(_ from: String) -> String {
    var units = Array(from.utf16)
    for change in changes { units.replaceSubrange(change.start..<change.end, with: Array(change.inserted.utf16)) }
    return String(decoding: units, as: UTF16.self)
  }

  // Keys

  func testTabMovesTypingFillsTheCopiesAndTheAppHearsOfEachStop() throws {
    let editor = open()
    try accept(editor, loop)
    XCTAssertEqual(picked(editor), "i")
    type("row", editor)
    XCTAssertEqual(editor.core.document.text(), "for (let row = 0; row < count; row++) {\n  \n}")
    try press(editor, "\t")
    XCTAssertEqual(picked(editor), "count")
    try press(editor, "\t", .shift)
    XCTAssertEqual(picked(editor), "row")
    try press(editor, "\t")
    try press(editor, "\t")
    XCTAssertFalse(editor.snippet.active)
    XCTAssertEqual(editor.core.selection, Selection(anchor: 42, head: 42))
    try press(editor, "\t")
    XCTAssertEqual(editor.core.document.text().suffix(8), "{\n      \n}".suffix(8), "a tab again")
    func event(_ start: Int, _ end: Int, _ hasPrevious: Bool, _ last: Bool) -> SnippetEvent {
      SnippetEvent(range: TextRange(start: start, end: end), hasPrevious: hasPrevious, last: last)
    }
    XCTAssertEqual(
      events,
      [
        event(9, 10, false, false), event(9, 12, false, false), event(24, 29, true, true), event(9, 12, false, false),
        event(24, 29, true, true), nil,
      ])
  }

  func testTheTabOfAKeyboardOnTheScreenMovesToo() throws {
    let editor = open()
    try accept(editor, loop)
    editor.textInput.insertText("\t")
    XCTAssertEqual(picked(editor), "count")
    editor.typeText("\t")
    XCTAssertFalse(editor.core.document.text().contains("count"), "the app's own tab is text")
  }

  func testAnOpenListTakesTheKeysFirst() throws {
    let editor = open(.popup)
    try accept(editor, "f(${1:a}, ${2:b})")
    type("co", editor)
    editor.core.setSelection(anchor: 4, head: 4)
    try offer(editor, "console", label: "console", snippet: false, keys: true)
    XCTAssertTrue(editor.completions.open)
    try press(editor, UIKeyCommand.inputEscape)
    XCTAssertFalse(editor.completions.open)
    XCTAssertTrue(editor.snippet.active, "Escape closed the list only")
    try offer(editor, "console", label: "console", snippet: false, keys: true)
    try press(editor, "\t")
    XCTAssertEqual(editor.core.document.text(), "f(console, b)")
    XCTAssertTrue(editor.snippet.active)
    try press(editor, "\t")
    XCTAssertEqual(picked(editor), "b")
  }

  func testEscapeThatEndsItIsUsedUpWithItsUpAndItsRepeats() throws {
    let editor = open()
    try accept(editor, loop)
    let input = editor.textInput
    XCTAssertTrue(input.pressed(.keyboardEscape, modifiers: []), "a sheet around the editor stays")
    XCTAssertFalse(editor.snippet.active)
    XCTAssertEqual(picked(editor), "i", "the text and the selection stay")
    // UIKit sends the command of the same key too, and again while it is held.
    for _ in 0..<2 { try press(editor, UIKeyCommand.inputEscape) }
    XCTAssertEqual(picked(editor), "i")
    XCTAssertTrue(input.released(.keyboardEscape))
    XCTAssertFalse(input.pressed(.keyboardEscape, modifiers: []), "the next one is for the screen")
    XCTAssertFalse(input.released(.keyboardEscape))
    editor.layoutIfNeeded()
    XCTAssertEqual(events.count, 2)
    XCTAssertEqual(events.last, .some(nil))
  }

  func testThePressThatFollowsTheCommandOfEscapeIsUsedUpToo() throws {
    let editor = open()
    try accept(editor, loop)
    try press(editor, UIKeyCommand.inputEscape)
    XCTAssertFalse(editor.snippet.active)
    XCTAssertTrue(editor.textInput.pressed(.keyboardEscape, modifiers: []))
    XCTAssertTrue(editor.textInput.released(.keyboardEscape))
  }

  func testEscapeWithAModifierEndsNothing() throws {
    let editor = open()
    try accept(editor, loop)
    for flags in [UIKeyModifierFlags.shift, .alternate, .command, .control] {
      XCTAssertFalse(editor.textInput.pressed(.keyboardEscape, modifiers: flags))
      _ = editor.textInput.released(.keyboardEscape)
      XCTAssertTrue(editor.snippet.active, "\(flags)")
    }
  }

  // UIKit repeats the command of a key that is held, or its text.
  func testAKeyThatIsHeldDoesItsOneThing() throws {
    let editor = open(.popup)
    let input = editor.textInput
    try offer(editor, "f(${1:a}, ${2:b}, ${3:c})", keys: true)
    _ = input.pressed(.keyboardTab, modifiers: [])
    for _ in 0..<3 { try press(editor, "\t") }
    input.insertText("\t")
    XCTAssertEqual(editor.core.document.text(), "f(a, b, c)")
    XCTAssertEqual(picked(editor), "a", "it took the item, and went no further")
    _ = input.released(.keyboardTab)
    _ = input.pressed(.keyboardTab, modifiers: [])
    for _ in 0..<3 { try press(editor, "\t") }
    XCTAssertEqual(picked(editor), "b")
    _ = input.released(.keyboardTab)
    try press(editor, "\t")
    XCTAssertEqual(picked(editor), "c")
  }

  func testAnEnterThatTookAnItemPutsNoLineInWhileItIsHeld() throws {
    let editor = open(.popup)
    let input = editor.textInput
    try offer(editor, "a = ${1:a}", keys: true)
    _ = input.pressed(.keyboardReturnOrEnter, modifiers: [])
    try press(editor, "\r")
    XCTAssertEqual(editor.core.document.text(), "a = a")
    for _ in 0..<3 { input.insertText("\n") }
    XCTAssertEqual(editor.core.document.text(), "a = a")
    _ = input.released(.keyboardReturnOrEnter)
    input.insertText("\n")
    XCTAssertEqual(editor.core.document.lineCount, 2, "the next one is a new line")
  }

  // Japanese and Chinese choose with Tab and go back with Escape.
  func testAKeyboardInTheMiddleOfAWordHasTabAndEscapeFirst() throws {
    let editor = open()
    try accept(editor, loop)
    let keys: [(String, UIKeyModifierFlags)] = [("\t", []), ("\t", .shift), (UIKeyCommand.inputEscape, [])]
    for (input, flags) in keys {
      XCTAssertNotNil(command(editor, input, flags))
      mark("ka", editor)
      XCTAssertNil(command(editor, input, flags), "\(input) \(flags)")
      editor.textInput.unmarkText()
    }
    XCTAssertNotNil(command(editor, UIKeyCommand.inputLeftArrow))
    mark("ka", editor)
    XCTAssertFalse(editor.textInput.pressed(.keyboardEscape, modifiers: []))
    XCTAssertTrue(editor.snippet.active)
    // It had no use for the Tab.
    let recorder = DelegateRecorder()
    editor.textInput.inputDelegate = recorder
    editor.textInput.insertText("\t")
    XCTAssertEqual(picked(editor), "count")
    XCTAssertNil(editor.textInput.markedTextRange)
    XCTAssertTrue(recorder.calls.contains("textDidChange"), "it must not go on with its word")
  }

  func testAMoveEndsTheWordOfTheKeyboardAndTellsItAlsoWhenTheCaretStays() throws {
    let editor = open()
    try accept(editor, "${1:a}$2${3:b}")
    mark("ka", editor)
    let recorder = DelegateRecorder()
    editor.textInput.inputDelegate = recorder
    XCTAssertTrue(editor.moveStop(forward: true))
    XCTAssertEqual(editor.core.selection, Selection(anchor: 2, head: 2))
    XCTAssertNil(editor.textInput.markedTextRange)
    XCTAssertTrue(recorder.calls.contains("textDidChange"))
  }

  func testTheRefMovesTakeTheFocusAndSayWhetherTheyMoved() throws {
    let editor = open()
    XCTAssertFalse(editor.moveStop(forward: true))
    try accept(editor, loop)
    XCTAssertTrue(editor.moveStop(forward: false), "Shift and Tab are used up on the first one too")
    XCTAssertEqual(picked(editor), "i")
    XCTAssertTrue(editor.moveStop(forward: true))
    XCTAssertTrue(editor.moveStop(forward: false))
    XCTAssertTrue(editor.textInput.isFirstResponder)
  }

  // What ends it

  func testReadOnlyABlurAnotherDocumentAndNoCompletionsEndIt() throws {
    let ends: [(String, (CodeEditorView) -> Void)] = [
      ("read-only", { $0.setReadOnly(true) }), ("a blur", { $0.blur() }),
      ("another document", { $0.setInitialText("new") }), ("another text", { $0.setText("new", keepHistory: false) }),
      ("no completions", { self.complete($0, .auto, enabled: false) }), ("an undo", { $0.undo() }),
    ]
    for (how, end) in ends {
      let editor = open()
      try accept(editor, loop)
      XCTAssertTrue(editor.snippet.active, how)
      XCTAssertFalse(editor.textInput.decorationLayers.stops.sublayers?.allSatisfy(\.isHidden) ?? true, how)
      events = []
      end(editor)
      XCTAssertFalse(editor.snippet.active, how)
      XCTAssertFalse(editor.core.snippets.state.active, how)
      editor.layoutIfNeeded()
      XCTAssertEqual(events.count, 1, how)
      XCTAssertEqual(events.last, .some(nil), how)
      XCTAssertTrue(editor.textInput.decorationLayers.stops.sublayers?.allSatisfy(\.isHidden) ?? false, how)
    }
  }

  func testAFocusThatIsLostForAMomentInAPressDoesNotEndIt() throws {
    let editor = open()
    let machine = editor.textInput.gestures.machine
    try accept(editor, loop)
    machine.down(x: 20, y: 30, time: 0)
    editor.blur()
    XCTAssertTrue(editor.snippet.active)
    XCTAssertTrue(editor.moveStop(forward: true))
    XCTAssertTrue(editor.textInput.isFirstResponder, "a move takes the focus")
    machine.cancel()
    XCTAssertTrue(editor.snippet.active)
    machine.down(x: 20, y: 30, time: 5)
    editor.blur()
    machine.cancel()
    XCTAssertFalse(editor.snippet.active, "one that did not come back")
  }

  func testAnEditorThatLeavesItsWindowWritesItsCopiesAndSendsItsLastNull() throws {
    let editor = open()
    try accept(editor, function)
    let before = editor.core.document.text()
    select(editor, last: "aa")
    mark("count", editor)
    events = []
    editor.window?.rootViewController = UIViewController()
    let text = "function count() {\n  one;\n  two;\n  return count;\n}"
    XCTAssertEqual(editor.core.document.text(), text)
    XCTAssertEqual(rebuilt(before), text)
    XCTAssertEqual(texts.last, text)
    spin(until: { !events.isEmpty })
    XCTAssertEqual(events, [nil])
  }

  func testAnEditorThatLeavesItsWindowUnderAFingerEndsItToo() throws {
    let editor = open()
    try accept(editor, loop)
    editor.textInput.gestures.machine.down(x: 20, y: 30, time: 0)
    events = []
    editor.window?.rootViewController = UIViewController()
    XCTAssertFalse(editor.snippet.active)
    spin(until: { !events.isEmpty })
    XCTAssertEqual(events, [nil])
  }

  func testAnEndInTheMiddleOfAWordLeavesTheCopiesWithIt() throws {
    let editor = open()
    try accept(editor, function)
    let before = editor.core.document.text()
    select(editor, last: "aa")
    mark("count", editor)
    editor.setReadOnly(true)
    let text = "function count() {\n  one;\n  two;\n  return count;\n}"
    XCTAssertEqual(editor.core.document.text(), text)
    XCTAssertEqual(rebuilt(before), text)
  }

  // JavaScript tells the app of the end itself.
  func testAnUnmountWritesItsCopiesAndSendsNothingMore() throws {
    let editor = open()
    try accept(editor, function)
    select(editor, last: "aa")
    mark("count", editor)
    events = []
    editor.close()
    XCTAssertEqual(texts.last, "function count() {\n  one;\n  two;\n  return count;\n}")
    editor.blur()
    editor.layoutIfNeeded()
    XCTAssertEqual(events, [])
    editor.window?.rootViewController = UIViewController()
    spin(until: { !events.isEmpty }, timeout: 0.2)
    XCTAssertEqual(events, [])
  }

  // Calls of the app and of the system around a composed word

  // The copies of the word go in first, so an app that applies each change as it comes has the same text.
  func testAMatchReplacedInsideTheWordTellsItsChangesInOrder() throws {
    for stop in ["f(${1:aa}, $1, ${2:b});", "f($1, ${1:aa}, ${2:b});"] {
      let editor = open()
      try accept(editor, stop)
      let before = editor.core.document.text()
      mark("total", editor)
      try editor.setSearch(SearchQuery(text: "tot"))
      let word = try XCTUnwrap(editor.textInput.session.marked)
      for _ in 0..<3 where editor.core.selection.min != word.start || editor.core.selection.isEmpty { _ = editor.findNext() }
      changes = []
      let start = editor.core.document.text()
      XCTAssertTrue(editor.replaceCurrent("X"))
      XCTAssertNotEqual(start, before)
      XCTAssertEqual(rebuilt(start), editor.core.document.text(), stop)
    }
  }

  // UIKit can keep this place, and it is the start whatever goes in there.
  func testTheBeginningOfTheDocumentStaysAtItsStart() throws {
    let editor = open()
    try accept(editor, "$1 = ${1:x};")
    select(editor, last: "x")
    let begin = editor.textInput.beginningOfDocument
    editor.textInput.deleteBackward()
    let kept = editor.textInput.beginningOfDocument
    editor.textInput.insertText("q")
    for place in [begin, kept] {
      XCTAssertEqual(editor.textInput.compare(place, to: editor.textInput.beginningOfDocument), .orderedSame)
    }
  }

  func testAnyCallOfTheAppInTheMiddleOfAWordLandsWhereItWasMeant() throws {
    let calls: [(String, (CodeEditorView, Int) -> Void, String)] = [
      ("insertText", { e, _ in e.insertText("X") }, "function coX() {\n  one;\n  two;\n  return coX;\n}"),
      ("replaceRange", { e, at in e.replaceRange(at, at + 3, "X") }, "function co() {\n  one;\n  X;\n  return co;\n}"),
      ("paste", { e, _ in
        UIPasteboard.general.string = "X"
        e.paste(origin: .api)
      }, "function coX() {\n  one;\n  two;\n  return coX;\n}"),
      ("cut", { e, _ in
        e.textInput.setMarkedText("cox", selectedRange: NSRange(location: 2, length: 1))
        e.cut(origin: .api)
      }, ""),
      ("setSelection", { e, at in e.core.setSelection(anchor: at, head: at + 3) }, ""),
      ("selectWord", { e, at in e.textInput.selectWord(at) }, ""),
      ("selectLine", { e, at in e.textInput.selectLine(at) }, ""),
      ("a tap", { e, at in e.textInput.placeCaret(at) }, ""),
      ("selectAll", { e, _ in e.selectAll() }, ""),
      ("indent", { e, _ in e.core.indent() }, "function co() {\n  one;\n  two;\n      return co;\n}"),
      ("outdent", { e, _ in e.core.outdent() }, "function co() {\n  one;\n  two;\nreturn co;\n}"),
      ("typeText", { e, _ in e.typeText("X") }, "function coX() {\n  one;\n  two;\n  return coX;\n}"),
      ("backspace", { e, _ in e.perform(.backspace) }, "function c() {\n  one;\n  two;\n  return c;\n}"),
      ("left", { e, _ in e.perform(.move(unit: .char, forward: false, extend: false)) }, ""),
      ("up", { e, _ in e.perform(.vertical(direction: -1, page: false, extend: false)) }, ""),
      ("findNext", { e, _ in _ = e.findNext() }, ""),
      ("findPrevious", { e, _ in _ = e.findPrevious() }, ""),
      ("replaceCurrent", { e, _ in
        _ = e.findNext()
        XCTAssertTrue(e.replaceCurrent("X"))
      }, "function co() {\n  one;\n  X;\n  return co;\n}"),
      ("replaceAll", { e, _ in XCTAssertEqual(e.replaceAll("X"), 1) }, "function co() {\n  one;\n  X;\n  return co;\n}"),
      ("replaceAll of the word", { e, _ in
        try? e.setSearch(SearchQuery(text: "co"))
        XCTAssertEqual(e.replaceAll("X"), 2, "both places have it")
      }, "function X() {\n  one;\n  two;\n  return X;\n}"),
    ]
    for (name, call, expected) in calls {
      let editor = open()
      try accept(editor, function)
      let before = editor.core.document.text()
      try editor.setSearch(SearchQuery(text: "two"))
      select(editor, last: "aa")
      mark("co", editor)
      XCTAssertTrue(editor.core.document.text().hasPrefix("function aa"), "the copy in front waits")
      let at = editor.core.document.text().range(of: "two")!.lowerBound.utf16Offset(in: editor.core.document.text())
      call(editor, at)
      let text = expected.isEmpty ? "function co() {\n  one;\n  two;\n  return co;\n}" : expected
      if name == "left" {
        // The caret is still in the word, whose copy goes on waiting.
        XCTAssertEqual(picked(editor), "")
        editor.textInput.unmarkText()
      }
      XCTAssertEqual(editor.core.document.text(), text, name)
      XCTAssertEqual(rebuilt(before), text, "\(name): the changes the app got make the same text")
      XCTAssertEqual(changes.map(\.revision), changes.map(\.revision).sorted(), "\(name): in their order")
      XCTAssertEqual(texts.last, text, name)
      let all = editor.core.document.text()
      switch name {
      case "setSelection", "selectWord", "findNext", "findPrevious": XCTAssertEqual(picked(editor), "two", name)
      case "selectLine": XCTAssertEqual(picked(editor), "  two;\n")
      case "selectAll": XCTAssertEqual(picked(editor), all)
      case "a tap": XCTAssertTrue(all.utf16.dropFirst(editor.core.selection.head).starts(with: "two".utf16))
      case "left": XCTAssertTrue(all.utf16.dropFirst(editor.core.selection.head).starts(with: "o;".utf16))
      default: break
      }
      if let marked = editor.textInput.session.marked, !name.hasPrefix("replaceAll of") {
        XCTAssertEqual(editor.core.document.text(marked.start, marked.end), "co", "\(name): the mark moved along")
      }
      changes = []
      texts = []
    }
  }

  func testAnEditOfTheAppMidWordLeavesTheKeyboardItsPlace() throws {
    let editor = open()
    try accept(editor, function)
    let before = editor.core.document.text()
    select(editor, last: "aa")
    mark("co", editor)
    editor.layoutIfNeeded()
    let one = editor.core.document.text().range(of: "one")!.lowerBound.utf16Offset(in: editor.core.document.text())
    editor.replaceRange(one, one + 3, "1")
    for word in ["cou", "coun", "count"] {
      mark(word, editor)
      editor.layoutIfNeeded()
      let text = editor.core.document.text()
      let end = text.range(of: word, options: .backwards)!.upperBound.utf16Offset(in: text)
      XCTAssertEqual(editor.core.selection, Selection(anchor: end, head: end), word)
      XCTAssertEqual(editor.textInput.text(in: try XCTUnwrap(editor.textInput.markedTextRange)), word)
    }
    editor.textInput.insertText("count")
    editor.textInput.insertText("Q")
    let text = "function countQ() {\n  1;\n  two;\n  return countQ;\n}"
    XCTAssertEqual(editor.core.document.text(), text)
    XCTAssertEqual(rebuilt(before), text)
  }

  func testAPlaceTheSystemHoldsIsStillAtItsLetterAfterTheCopiesWentIn() throws {
    let editor = open()
    try accept(editor, function)
    select(editor, last: "aa")
    let input = editor.textInput
    mark("count", editor)
    let marked = try XCTUnwrap(input.markedTextRange)
    let end = try XCTUnwrap(input.position(from: input.endOfDocument, offset: -1))
    let caret = try XCTUnwrap(input.selectedTextRange)
    input.unmarkText()
    XCTAssertEqual(input.text(in: marked), "count")
    XCTAssertEqual(input.text(in: try XCTUnwrap(input.textRange(from: end, to: input.endOfDocument))), "}")
    XCTAssertEqual(input.offset(from: marked.start, to: caret.start), 5)
    XCTAssertEqual(input.offset(from: marked.start, to: marked.end), 5)
    XCTAssertEqual(input.compare(marked.end, to: caret.start), .orderedSame)
    XCTAssertEqual(input.compare(caret.start, to: try XCTUnwrap(input.selectedTextRange).start), .orderedSame)
    XCTAssertEqual(input.caretRect(for: caret.start), input.caretRect(for: try XCTUnwrap(input.selectedTextRange).start))
    input.replace(marked, withText: "row")
    XCTAssertEqual(editor.core.document.text(), "function row() {\n  one;\n  two;\n  return row;\n}")
    // A letter goes into the copy in front at once, which the system did not ask for.
    let held = try XCTUnwrap(input.selectedTextRange)
    input.insertText("s")
    XCTAssertEqual(input.offset(from: held.start, to: try XCTUnwrap(input.selectedTextRange).start), 1)
  }

  func testTheKeyboardHearsOfTheMovedTextInTheFrameAfterItsWordAndNotOfALetter() throws {
    let editor = open()
    try accept(editor, function)
    select(editor, last: "aa")
    editor.layoutIfNeeded()
    let recorder = DelegateRecorder()
    editor.textInput.inputDelegate = recorder
    type("c", editor)
    editor.textInput.deleteBackward()
    type("d", editor)
    XCTAssertEqual(recorder.calls, [], "Korean is a delete and an insert for each letter")
    mark("do", editor)
    editor.layoutIfNeeded()
    editor.textInput.insertText("do")
    XCTAssertEqual(recorder.calls, [], "not in the middle of its calls")
    mark("n", editor)
    editor.layoutIfNeeded()
    XCTAssertEqual(recorder.calls, [], "it went on with another word")
    editor.textInput.unmarkText()
    editor.layoutIfNeeded()
    XCTAssertEqual(
      recorder.calls, ["selectionWillChange", "selectionDidChange", "textWillChange", "textDidChange"])
  }

  // Each time takes the keyboard of the system longer than the whole edit.
  func testTheKeyboardHearsOnceOfAnEditWithManyChanges() throws {
    let editor = open()
    try accept(editor, "$1" + String(repeating: " $1", count: 100))
    type("q", editor)
    let recorder = DelegateRecorder()
    editor.textInput.inputDelegate = recorder
    let once = ["selectionWillChange", "selectionDidChange", "textWillChange", "textDidChange"]
    editor.undo()
    XCTAssertEqual(recorder.calls, once)
    recorder.calls = []
    editor.insertText("w")
    XCTAssertEqual(recorder.calls, once)
    recorder.calls = []
    editor.core.selectAll()
    XCTAssertEqual(recorder.calls, ["selectionWillChange", "selectionDidChange"])
  }

  func testAHandleGoesOnFromWhereItsOtherEndIsNow() throws {
    let editor = open()
    try accept(editor, function)
    select(editor, last: "return")
    editor.layoutIfNeeded()
    // A handle is held at the front of "return", and the app puts a longer name in above it.
    let pan = editor.textInput.dragRecognizers[1]
    let held = Held(target: nil, action: nil)
    held.at = pan.view
    held.point = CGPoint(x: pan.view?.frame.midX ?? 0, y: pan.view?.frame.midY ?? 0)
    held.now = .began
    let drag = NSSelectorFromString("drag:")
    editor.textInput.perform(drag, with: held)
    XCTAssertEqual(picked(editor), "return")
    editor.replaceRange(9, 11, "longer")
    editor.layoutIfNeeded()
    held.now = .changed
    editor.textInput.perform(drag, with: held)
    XCTAssertEqual(picked(editor), "return")
    held.now = .ended
    editor.textInput.perform(drag, with: held)
  }

  func testAFocusThatIsLostForAMomentInADragDoesNotEndIt() throws {
    let editor = open()
    try accept(editor, loop)
    // The first touch brings the handles, and the one at the end goes nowhere.
    editor.textInput.gestures.machine.down(x: 20, y: 30, time: 0)
    editor.textInput.gestures.machine.cancel()
    XCTAssertTrue(showsHandles(editor))
    let held = Held(target: nil, action: nil)
    held.at = editor.textInput.dragRecognizers[2].view
    let drag = NSSelectorFromString("drag:")
    held.now = .began
    editor.textInput.perform(drag, with: held)
    XCTAssertEqual(picked(editor), "i")
    editor.blur()
    XCTAssertTrue(editor.snippet.active)
    held.now = .ended
    editor.textInput.perform(drag, with: held)
    XCTAssertFalse(editor.snippet.active, "one that did not come back")
  }

  private final class Held: UIPanGestureRecognizer {
    weak var at: UIView?
    var point = CGPoint.zero
    var now = UIGestureRecognizer.State.possible
    override var view: UIView? { at }
    override var state: UIGestureRecognizer.State {
      get { now }
      set {}
    }
    override func location(in view: UIView?) -> CGPoint { point }
  }

  // What the app hears

  func testTheAppGetsOneTextForEachEditAndItsChangesInOrder() throws {
    let editor = open()
    try accept(editor, "$1" + String(repeating: " $1", count: 100))
    type("q", editor)
    XCTAssertEqual(changes.count, 101)
    XCTAssertEqual(texts.count, 1)
    XCTAssertEqual(texts.last, editor.core.document.text())
    // In the last one the word goes into all the others when a key ends it.
    select(editor, last: "q")
    texts = []
    mark("ab", editor)
    editor.perform(.newline)
    XCTAssertEqual(texts.count, 2, "one for the marked text and one for the key that ended it")
    XCTAssertEqual(texts.last, editor.core.document.text())
    let calls: [(String, (CodeEditorView) -> Void)] = [
      ("typeText", { $0.typeText("d") }), ("insertText", { $0.insertText("e") }),
      ("replaceRange", { $0.replaceRange(0, 0, "f") }), ("undo", { $0.undo() }),
      ("setText", { $0.setText("new", keepHistory: false) }),
    ]
    for (name, call) in calls {
      let editor = open()
      try accept(editor, function)
      select(editor, last: "aa")
      mark("c", editor)
      texts = []
      call(editor)
      XCTAssertEqual(texts, [editor.core.document.text()], name)
    }
  }

  // A listener that edits hears of its own edit after the one it answers, and the last selection is the newest one.
  func testAListenerThatEditsHearsEverythingInItsOrder() throws {
    let editor = open()
    try accept(editor, function)
    var selections: [Selection] = []
    editor.onSelectionChange = { [unowned editor] selection in
      selections.append(selection)
      if selections.count == 1 { editor.core.setSelection(anchor: 0, head: 0) }
    }
    editor.onChange = { [unowned self, unowned editor] change, _ in
      changes.append(change)
      if change.inserted == "q", change.start == 9 { editor.replaceRange(0, 0, "// ") }
    }
    let before = editor.core.document.text()
    type("q", editor)
    XCTAssertEqual(changes.map(\.revision), changes.map(\.revision).sorted())
    XCTAssertEqual(rebuilt(before), editor.core.document.text())
    XCTAssertEqual(editor.core.document.text(), "// function q() {\n  one;\n  two;\n  return q;\n}")
    for _ in 0..<3 { editor.layoutIfNeeded() }
    XCTAssertEqual(selections.last, editor.core.selection)
  }

  // Handles

  private func showsHandles(_ editor: CodeEditorView) -> Bool {
    editor.layoutIfNeeded()
    return editor.textInput.handleViews.contains { !$0.isHidden }
  }

  func testAStopTheEditorSelectedHasNoHandlesUntilAFingerTouchesTheText() throws {
    let editor = open()
    try accept(editor, loop)
    XCTAssertFalse(showsHandles(editor))
    try press(editor, "\t")
    XCTAssertFalse(showsHandles(editor))
    let machine = editor.textInput.gestures.machine
    machine.down(x: 20, y: 30, time: 0)
    XCTAssertTrue(showsHandles(editor), "the finger is there")
    machine.cancel()
    try press(editor, "\t", .shift)
    XCTAssertFalse(showsHandles(editor), "another stop")
    editor.perform(.move(unit: .char, forward: true, extend: true))
    XCTAssertTrue(showsHandles(editor), "a selection made by hand")
  }

  func testAnEditThatLeavesTheStopSelectedBringsNoHandles() throws {
    let editor = open()
    editor.setEditorSettings(EditorSettings(autoCloseBrackets: true))
    try accept(editor, loop)
    try press(editor, "\t")
    editor.textInput.insertText("(")
    XCTAssertEqual(picked(editor), "count")
    XCTAssertTrue(editor.core.document.text().contains("(count)"))
    XCTAssertFalse(showsHandles(editor), "new brackets around it")
    editor.undo()
    XCTAssertEqual(picked(editor), "count")
    XCTAssertFalse(showsHandles(editor))
    type("x", editor)
    editor.undo()
    XCTAssertEqual(picked(editor), "count")
    XCTAssertFalse(showsHandles(editor), "typed over and taken back")
    // Typed over, the stop is no selection of the editor any more.
    type("x", editor)
    editor.textInput.setMarkedText("yz", selectedRange: NSRange(location: 0, length: 2))
    XCTAssertEqual(picked(editor), "yz")
    XCTAssertTrue(showsHandles(editor), "as without a snippet")
  }

  func testAnUndoBackToASelectionMadeByTouchHasItsHandles() throws {
    for inSnippet in [false, true] {
      let editor = open(.popup, text: "word word ")
      if inSnippet { try accept(editor, "${1:one} ${2:two}") }
      editor.textInput.gestures.machine.down(x: 10, y: 10, time: 0)
      editor.textInput.gestures.machine.cancel()
      if inSnippet { select(editor, last: "on") } else { editor.textInput.selectWord(2) }
      let selected = picked(editor)
      XCTAssertTrue(showsHandles(editor))
      type("f", editor)
      try accept(editor, "plain", snippet: false)
      XCTAssertTrue(editor.core.document.text().contains("plain"))
      XCTAssertEqual(editor.snippet.active, inSnippet)
      for _ in 0..<2 { editor.undo() }
      XCTAssertEqual(picked(editor), selected)
      XCTAssertTrue(showsHandles(editor), "in a snippet: \(inSnippet)")
    }
  }

  // The boxes

  private func shapes(_ editor: CodeEditorView) -> [StillShapeLayer] {
    (editor.textInput.decorationLayers.stops.sublayers ?? []).compactMap { $0 as? StillShapeLayer }.filter { !$0.isHidden }
  }

  /// The boxes of a path, one for each part that begins.
  private func boxes(_ path: CGPath?) -> [CGRect] {
    var parts: [CGMutablePath] = []
    path?.applyWithBlock { element in
      let points = element.pointee.points
      switch element.pointee.type {
      case .moveToPoint:
        parts.append(CGMutablePath())
        parts.last?.move(to: points[0])
      case .addLineToPoint: parts.last?.addLine(to: points[0])
      case .addCurveToPoint: parts.last?.addCurve(to: points[2], control1: points[0], control2: points[1])
      default: break
      }
    }
    return parts.map(\.boundingBoxOfPath)
  }

  func testEachStopHasABoxUnderTheSelectionInTheFrameOfItsText() throws {
    let editor = open()
    XCTAssertEqual(shapes(editor).count, 0)
    try accept(editor, loop)
    let found = shapes(editor)
    // The ones with letters, the line around the current one and its copies, and the empty last one in that color.
    XCTAssertEqual(found.map { boxes($0.path).count }, [4, 3, 1])
    let first = try XCTUnwrap(boxes(found[0].path).first)
    let start = editor.caretRect(offset: 9)
    let end = editor.caretRect(offset: 10)
    XCTAssertEqual(first.minX, start.minX - 1, accuracy: 0.5)
    XCTAssertEqual(first.maxX, end.minX + 1, accuracy: 0.5)
    XCTAssertGreaterThanOrEqual(first.minY, start.minY)
    XCTAssertLessThanOrEqual(first.maxY, start.maxY)
    XCTAssertEqual(boxes(found[2].path).first?.width ?? 0, 2, accuracy: 0.01)
    let layers = try XCTUnwrap(editor.textInput.layer.sublayers)
    let stops = try XCTUnwrap(layers.firstIndex { $0 === editor.textInput.decorationLayers.stops })
    let selection = try XCTUnwrap(layers.firstIndex { $0 === editor.textInput.selectionContainer.layer })
    let line = try XCTUnwrap(layers.firstIndex { $0 === editor.textInput.decorations.activeLine })
    XCTAssertLessThan(stops, selection)
    XCTAssertGreaterThan(stops, line)
    type("index", editor)
    let typed = boxes(shapes(editor)[0].path)
    XCTAssertEqual(typed[0].maxX, editor.caretRect(offset: 14).minX + 1, accuracy: 0.5, "in the frame of the letter")
  }

  // In one shape the two would be painted as one.
  func testABoxInABoxLiesOverIt() throws {
    let editor = open()
    try accept(editor, "${1:outer(${2:inner})} ${3:x}")
    let fills = shapes(editor).filter { $0.fillColor != nil && $0.strokeColor == nil }
    XCTAssertEqual(fills.map { boxes($0.path).count }, [2, 1, 1], "two beside each other, the last one, and the one inside")
  }

  func testAWrappedStopHasABoxOnEachRowInsideOfTheText() throws {
    // In one of these widths the space at the end of a row hangs over.
    for width in stride(from: CGFloat(200), to: 240, by: 5) {
      let editor = launch(width: width, height: 400)
      editor.setSoftWrap(true)
      prepare(editor, .auto)
      try accept(editor, "log(${1:'a long message that goes on until it does not fit'})")
      let rows = boxes(shapes(editor)[0].path)
      XCTAssertGreaterThan(rows.count, 2)
      let right = editor.textPadding + CGFloat(editor.viewport.wrapWidth)
      XCTAssertTrue(rows.allSatisfy { $0.maxX <= right + 1 }, "\(rows) in \(right)")
      XCTAssertEqual(Set(rows.map { ($0.minY / CGFloat(editor.viewport.rowHeight)).rounded(.down) }).count, rows.count)
    }
  }

  func testStopsOutOfTheWindowDrawNothingAndAreThereAfterAScroll() throws {
    let editor = open()
    try accept(editor, "${1:top}" + String(repeating: "\n", count: 200) + "${2:end}$0")
    XCTAssertEqual(shapes(editor).flatMap { boxes($0.path) }.count, 2)
    try press(editor, "\t")
    XCTAssertEqual(shapes(editor).flatMap { boxes($0.path) }.count, 3, "the second with its line, and the last one")
  }

  // Colors

  /// Gives each laid out line the styles of a parse, one for every two letters, since no language is here.
  private func paint(_ editor: CodeEditorView) {
    editor.layoutIfNeeded()
    for line in 0..<editor.core.document.lineCount {
      guard let entry = editor.cache[line] else { continue }
      let count = editor.core.document.lineLength(line)
      let spans = stride(from: 0, to: count, by: 2).flatMap { [$0, min($0 + 2, count), 1 + $0 % 3] }
      editor.cache.put(line, CodeEditorView.Entry(id: entry.id, layout: entry.layout, spans: spans, revision: -1))
    }
  }

  func testEveryLineAnEditChangedKeepsItsColorsUntilTheParse() throws {
    let editor = open()
    try accept(editor, function)
    paint(editor)
    type("q", editor)
    for line in [0, 3] { XCTAssertNotNil(editor.cache[line]?.spans, "line \(line) after a letter") }
    paint(editor)
    editor.textInput.insertText("\n")
    editor.layoutIfNeeded()
    for line in [0, 1, 2, 3, 4, 5] { XCTAssertNotNil(editor.cache[line]?.spans, "line \(line) after Enter") }
  }

  func testLinesKeepTheirColorsWhenTheLineNumbersGetWider() throws {
    let editor = open(text: (1...98).map { "line \($0)" }.joined(separator: "\n") + "\n")
    try accept(editor, "${1:a};")
    let width = editor.viewport.gutterWidth
    paint(editor)
    editor.textInput.insertText("\n")
    editor.layoutIfNeeded()
    XCTAssertGreaterThan(editor.viewport.gutterWidth, width)
    for line in editor.viewport.firstVisibleLine()..<98 {
      XCTAssertNotNil(editor.cache[line]?.spans, "line \(line)")
    }
  }

  // The bar

  private func bar(_ editor: CodeEditorView) -> SnippetBar? {
    editor.suggestionOverlay?.bar.flatMap { $0.shows && !$0.leaves ? $0 : nil }
  }

  private func chip(_ bar: SnippetBar) throws -> UIView {
    try XCTUnwrap(bar.slider.subviews.first { $0.isAccessibilityElement })
  }

  private func says(_ editor: CodeEditorView) -> String? {
    bar(editor).flatMap { try? chip($0).accessibilityLabel }
  }

  private func middle(_ view: UIView) -> CGPoint {
    view.convert(CGPoint(x: view.bounds.midX, y: view.bounds.midY), to: nil)
  }

  private func watch(_ view: UIView) throws -> TouchWatch {
    try XCTUnwrap(view.gestureRecognizers?.compactMap { $0 as? TouchWatch }.first)
  }

  private func down(_ view: UIView, at point: CGPoint) throws -> Finger {
    let finger = Finger()
    finger.point = point
    try watch(view).touchesBegan([finger], with: Press())
    return finger
  }

  private func up(_ finger: Finger, _ view: UIView) throws {
    try watch(view).touchesEnded([finger], with: Press())
    try watch(view).reset()
  }

  private func tap(_ view: UIView, at point: CGPoint) throws {
    try up(try down(view, at: point), view)
  }

  private func isOn(_ view: UIView, _ point: CGPoint) -> Bool {
    view.window?.hitTest(point, with: nil)?.isDescendant(of: view) ?? false
  }

  func testTheBarStandsOnTheKeyboardAndATapOnItGoesOn() throws {
    for display in [CompletionDisplay.auto, .strip, .popup] {
      let editor = open(display)
      editor.setKeyboardOffset(20)
      editor.applyKeyboardTop(300)
      try accept(editor, loop)
      let bar = try XCTUnwrap(bar(editor), "\(display)")
      XCTAssertEqual(bar.frame, CGRect(x: 0, y: 300 - 20 - 42, width: 390, height: 42), "\(display)")
      XCTAssertEqual(says(editor), "Next")
      XCTAssertIdentical(bar.superview, editor.window)
      let chip = try chip(bar)
      XCTAssertEqual(chip.frame.origin, CGPoint(x: 10, y: 5))
      XCTAssertEqual(chip.frame.height, 32)
      XCTAssertGreaterThanOrEqual(chip.frame.width, 44)
      let point = middle(chip)
      XCTAssertTrue(isOn(bar, point))
      // The space over the chip counts for it, the one beside it does not.
      try tap(bar, at: CGPoint(x: 300, y: point.y))
      XCTAssertEqual(picked(editor), "i")
      try tap(bar, at: CGPoint(x: point.x, y: point.y - 20))
      XCTAssertEqual(picked(editor), "count", "\(display)")
      XCTAssertTrue(editor.textInput.isFirstResponder)
      editor.layoutIfNeeded()
      XCTAssertEqual(says(editor), "Done")
      XCTAssertIdentical(self.bar(editor), bar)
      try tap(bar, at: point)
      XCTAssertFalse(editor.snippet.active)
      editor.layoutIfNeeded()
      XCTAssertTrue(bar.leaves, "it slides out")
      spin(until: { !bar.shows })
      XCTAssertFalse(bar.shows)
    }
  }

  func testThereIsNoBarWithKeysAFloatingKeyboardOrAListOfTheApp() throws {
    for (display, top) in [(CompletionDisplay.auto, CGFloat(600)), (.auto, 520), (.strip, 600), (.popup, 600)] {
      let editor = open(display)
      editor.applyKeyboardTop(top)
      try accept(editor, loop)
      XCTAssertNil(bar(editor), "\(display) \(top)")
      // A keyboard that comes brings it, and one that goes takes it along.
      editor.applyKeyboardTop(300)
      editor.layoutIfNeeded()
      XCTAssertEqual(says(editor), "Next", "\(display)")
      editor.applyKeyboardTop(top)
      editor.layoutIfNeeded()
      XCTAssertNil(bar(editor), "\(display) \(top)")
    }
    let editor = open(.app)
    let window = try XCTUnwrap(editor.window)
    let views = window.subviews.count
    editor.applyKeyboardTop(300)
    try accept(editor, loop)
    XCTAssertTrue(editor.snippet.active)
    XCTAssertNil(editor.suggestionOverlay)
    XCTAssertEqual(window.subviews.count, views)
  }

  func testEachTapOfAFastDoubleTapOnNextMovesOn() throws {
    let editor = open()
    editor.applyKeyboardTop(300)
    try accept(editor, "f(${1:a}, ${2:b}, ${3:c})")
    let bar = try XCTUnwrap(bar(editor))
    let point = middle(try chip(bar))
    try tap(bar, at: point)
    XCTAssertTrue(isOn(bar, point))
    try tap(bar, at: point)
    XCTAssertEqual(picked(editor), "c")
  }

  func testASecondTapAfterDoneReachesNoText() throws {
    let editor = open(text: String(repeating: "line\n", count: 40))
    editor.setAvoidKeyboard(true)
    editor.applyKeyboardTop(300)
    try accept(editor, "f(${1:a})")
    let bar = try XCTUnwrap(bar(editor))
    let window = try XCTUnwrap(editor.window)
    let point = middle(try chip(bar))
    try tap(bar, at: point)
    XCTAssertFalse(editor.snippet.active)
    let caret = editor.core.selection
    func isForTheText(_ point: CGPoint) -> Bool { window.hitTest(point, with: nil)?.isDescendant(of: editor) ?? false }
    XCTAssertFalse(isForTheText(point))
    bar.vanish()
    XCTAssertFalse(isForTheText(point), "the cover outlives the bar")
    // Further away than the cover reaches, and still a double tap.
    let place = editor.textInput.convert(CGPoint(x: point.x + 30, y: point.y), from: nil)
    let machine = editor.textInput.gestures.machine
    let now = ProcessInfo.processInfo.systemUptime
    machine.down(x: place.x, y: place.y, time: now)
    machine.up(x: place.x, y: place.y, time: now)
    XCTAssertEqual(editor.core.selection, caret)
    spin(until: { isForTheText(point) })
    XCTAssertTrue(isForTheText(point), "a later tap is for the text")
  }

  func testTheSecondTapOnAnItemIsNoNext() throws {
    let editor = open()
    editor.applyKeyboardTop(300)
    try offer(editor, "f(${1:a}, ${2:b}, ${3:c})")
    let strip = try XCTUnwrap(editor.suggestionOverlay?.panel)
    let row = try XCTUnwrap(strip.list.visibleCells.first { $0.accessibilityLabel == "fold" })
    let point = middle(row)
    try tap(strip, at: point)
    editor.layoutIfNeeded()
    XCTAssertEqual(picked(editor), "a")
    let bar = try XCTUnwrap(bar(editor))
    XCTAssertTrue(strip.isHidden, "the bar took its place")
    XCTAssertNil(bar.slider.layer.animationKeys(), "without a motion")
    XCTAssertFalse(isOn(bar, point), "the cover lies over it")
    // Beside the cover, and still the second half of the tap.
    let chip = try chip(bar)
    try tap(bar, at: CGPoint(x: middle(chip).x, y: point.y))
    XCTAssertEqual(picked(editor), "a")
    spin(until: { false }, timeout: 0.35)
    XCTAssertTrue(isOn(bar, middle(chip)))
    try tap(bar, at: middle(chip))
    XCTAssertEqual(picked(editor), "b")
  }

  func testAFingerThatWasDownOnAListOrOnNextPressesNothingElse() throws {
    let editor = open()
    editor.applyKeyboardTop(300)
    try accept(editor, "f(${1:a}, ${2:b}, ${3:c})")
    let bar = try XCTUnwrap(bar(editor))
    let point = middle(try chip(bar))
    // The list takes the bar's place under the finger, and the other way round.
    let first = try down(bar, at: point)
    try offer(editor, "console", label: "console", snippet: false)
    let strip = try XCTUnwrap(editor.suggestionOverlay?.panel)
    XCTAssertFalse(bar.shows)
    XCTAssertFalse(strip.isHidden)
    try up(first, bar)
    XCTAssertEqual(editor.snippet.current.range.start, 2, "still the first stop")
    let second = try down(strip, at: middle(strip.list.visibleCells[0]))
    editor.completions.hide()
    editor.layoutIfNeeded()
    XCTAssertTrue(bar.shows)
    try up(second, strip)
    XCTAssertEqual(editor.snippet.current.range.start, 2)
    XCTAssertEqual(editor.core.document.text(), "f(a, b, c)")
    // The bar is back before the finger that pressed it comes up.
    let held = try down(bar, at: point)
    try offer(editor, "console", label: "console", snippet: false)
    XCTAssertFalse(bar.shows)
    editor.completions.hide()
    editor.layoutIfNeeded()
    XCTAssertTrue(bar.shows)
    try up(held, bar)
    XCTAssertEqual(editor.snippet.current.range.start, 2)
    // The snippet ends under a finger.
    let text = editor.core.document.text()
    let third = try down(bar, at: point)
    XCTAssertTrue(editor.stopTakes(.end))
    editor.layoutIfNeeded()
    try up(third, bar)
    spin(until: { !bar.shows })
    XCTAssertEqual(editor.core.document.text(), text)
    XCTAssertEqual(editor.core.selection, Selection(anchor: 3, head: 3))
  }

  func testAListAndTheBarTakeTurnsWithNoFrameInBetween() throws {
    let editor = open()
    editor.applyKeyboardTop(300)
    try accept(editor, "console ${1:a} ${2:b}")
    let bar = try XCTUnwrap(bar(editor))
    spin(until: { bar.slider.layer.animationKeys() == nil })
    type("co", editor)
    let strip = try XCTUnwrap(editor.suggestionOverlay?.panel)
    XCTAssertFalse(strip.isHidden)
    XCTAssertFalse(bar.shows)
    XCTAssertEqual(strip.body.transform, .identity)
    XCTAssertNil(strip.body.layer.animationKeys(), "no slide")
    for _ in 0..<2 { editor.textInput.deleteBackward() }
    editor.layoutIfNeeded()
    XCTAssertTrue(strip.isHidden)
    XCTAssertEqual(says(editor), "Next")
    XCTAssertEqual(bar.slider.transform, .identity)
    XCTAssertNil(bar.slider.layer.animationKeys())
  }

  func testAPopupOpensOverTheBarWhichStays() throws {
    let editor = open(.popup)
    editor.applyKeyboardTop(300)
    try accept(editor, "console ${1:a} ${2:b}")
    let bar = try XCTUnwrap(bar(editor))
    type("co", editor)
    let popup = try XCTUnwrap(editor.suggestionOverlay?.panel)
    XCTAssertFalse(popup.isHidden)
    XCTAssertIdentical(self.bar(editor), bar)
    let views = try XCTUnwrap(editor.window?.subviews)
    XCTAssertLessThan(try XCTUnwrap(views.firstIndex(of: bar)), try XCTUnwrap(views.firstIndex(of: popup)))
  }

  func testAPopupWithMoreRowsThanFitLeavesTheBarFree() throws {
    for lines in 3..<12 {
      let words = "coAa coAb coAc coAd coAe coAf coAg"
      let editor = open(.popup, text: words + String(repeating: "\n", count: lines))
      editor.applyKeyboardTop(300)
      try accept(editor, "log(${1:a}, ${2:b})")
      type("co", editor)
      let popup = try XCTUnwrap(editor.suggestionOverlay?.panel)
      let bar = try XCTUnwrap(bar(editor))
      XCTAssertFalse(popup.isHidden)
      let end = popup.convert(popup.bounds, to: nil).maxY
      XCTAssertLessThanOrEqual(end, bar.convert(bar.bounds, to: nil).minY + 0.5, "\(lines) lines above")
    }
  }

  func testABarThatComesWithTheKeyboardGoesUnderTheOpenPopup() throws {
    let editor = open(.popup)
    try accept(editor, "console ${1:a} ${2:b}")
    type("co", editor)
    let popup = try XCTUnwrap(editor.suggestionOverlay?.panel)
    XCTAssertNil(bar(editor))
    editor.applyKeyboardTop(300)
    editor.layoutIfNeeded()
    XCTAssertFalse(popup.isHidden)
    let bar = try XCTUnwrap(bar(editor))
    let views = try XCTUnwrap(editor.window?.subviews)
    XCTAssertLessThan(try XCTUnwrap(views.firstIndex(of: bar)), try XCTUnwrap(views.firstIndex(of: popup)))
  }

  func testTheRoomOfTheBarIsThereFromTheFrameOfTheAccept() throws {
    let editor = open(.popup, text: String(repeating: "word\n", count: 80))
    editor.setAvoidKeyboard(true)
    editor.applyKeyboardTop(300)
    editor.layoutIfNeeded()
    XCTAssertEqual(editor.keyboardInset, 300)
    try offer(editor, loop)
    var scrolls: [CGFloat] = []
    editor.onScroll = { scrolls.append($0.scrollY) }
    try take(editor)
    editor.layoutIfNeeded()
    XCTAssertEqual(editor.keyboardInset, 342)
    XCTAssertLessThanOrEqual(try XCTUnwrap(editor.latestFrame.caret).maxY, 300 - 42)
    for _ in 0..<3 {
      editor.setNeedsLayout()
      editor.layoutIfNeeded()
    }
    XCTAssertLessThanOrEqual(scrolls.count, 1, "one reveal moves the text and not two: \(scrolls)")
    XCTAssertTrue(editor.stopTakes(.end))
    editor.layoutIfNeeded()
    XCTAssertEqual(editor.keyboardInset, 300)
  }

  func testTheStopThatIsSelectedIsInViewAlsoOverTheBarAndOnAPage() throws {
    let editor = launch(width: 390, height: 600)
    let window = try XCTUnwrap(editor.window)
    let page = UIScrollView(frame: window.bounds)
    page.contentInsetAdjustmentBehavior = .never
    page.contentSize = CGSize(width: 390, height: 4000)
    let controller = UIViewController()
    controller.view = page
    window.rootViewController = controller
    editor.frame = CGRect(x: 0, y: 200, width: 390, height: 3000)
    page.addSubview(editor)
    editor.setScrollEnabled(false)
    editor.setAvoidKeyboard(true)
    prepare(editor, .popup)
    window.layoutIfNeeded()
    editor.applyKeyboardTop(300)
    try accept(editor, "${1:a}" + String(repeating: "\n", count: 60) + "${2:b}")
    XCTAssertTrue(editor.moveStop(forward: true))
    window.layoutIfNeeded()
    let caret = try XCTUnwrap(editor.latestFrame.caret)
    XCTAssertEqual(editor.convert(caret, to: nil).maxY, 300 - 42, accuracy: 1.5)
    XCTAssertTrue(editor.moveStop(forward: false))
    window.layoutIfNeeded()
    XCTAssertGreaterThanOrEqual(editor.convert(try XCTUnwrap(editor.latestFrame.caret), to: nil).minY, -0.5)
  }

  func testTheBarLeavesWithTheKeyboardAlsoWhileAPopupFades() throws {
    let editor = open(.popup)
    editor.applyKeyboardTop(300)
    try accept(editor, "console ${1:a} ${2:b}")
    let bar = try XCTUnwrap(bar(editor))
    spin(until: { bar.slider.layer.animationKeys() == nil })
    type("co", editor)
    let popup = try XCTUnwrap(editor.suggestionOverlay?.panel)
    XCTAssertFalse(popup.isHidden)
    editor.applyKeyboardTop(300, rest: 600)
    editor.blur()
    editor.layoutIfNeeded()
    editor.applyKeyboardTop(400, rest: 600)
    XCTAssertEqual(bar.frame.maxY, 400, accuracy: 0.5)
    let sunk = bar.slider.transform.ty
    XCTAssertGreaterThan(sunk, 0)
    spin(until: { popup.isHidden })
    XCTAssertTrue(bar.shows, "the popup is gone, and the bar still rides")
    editor.applyKeyboardTop(500, rest: 600)
    XCTAssertGreaterThan(bar.slider.transform.ty, sunk)
    editor.applyKeyboardTop(600)
    XCTAssertFalse(bar.shows)
  }

  func testTheBarOfAnEditorInAModalIsInTheModal() throws {
    let below = launch(width: 390, height: 600)
    let window = try XCTUnwrap(below.window)
    let modal = UIViewController()
    modal.modalPresentationStyle = .overFullScreen
    let editor = CodeEditorView(frame: CGRect(x: 0, y: 0, width: 390, height: 200))
    modal.view.addSubview(editor)
    window.rootViewController?.present(modal, animated: false)
    spin(until: { editor.window != nil })
    prepare(editor, .auto)
    editor.applyKeyboardTop(300)
    try accept(editor, loop)
    let bar = try XCTUnwrap(bar(editor))
    XCTAssertIdentical(bar.superview, modal.presentationController?.containerView)
    XCTAssertTrue(isOn(bar, middle(try chip(bar))))
    window.rootViewController?.dismiss(animated: false)
  }

  func testVoiceOverFindsTheChipAsAButtonAndActivatesIt() throws {
    let editor = open()
    editor.applyKeyboardTop(300)
    try accept(editor, loop)
    let bar = try XCTUnwrap(bar(editor))
    let chip = try chip(bar)
    XCTAssertFalse(bar.isAccessibilityElement)
    XCTAssertFalse(bar.accessibilityElementsHidden || bar.slider.accessibilityElementsHidden)
    XCTAssertEqual(chip.accessibilityLabel, "Next")
    XCTAssertEqual(chip.accessibilityTraits, .button)
    XCTAssertTrue(chip.accessibilityActivate())
    editor.layoutIfNeeded()
    XCTAssertEqual(picked(editor), "count")
    XCTAssertEqual(chip.accessibilityLabel, "Done")
    XCTAssertTrue(chip.accessibilityActivate())
    XCTAssertFalse(chip.accessibilityActivate(), "there is nothing left to go to")
  }

  // VoiceOver can hold the chip for longer than it is on the screen.
  func testAChipThatLeavesWithTheKeyboardMovesNothing() throws {
    let editor = open()
    editor.applyKeyboardTop(300)
    try accept(editor, loop)
    let bar = try XCTUnwrap(bar(editor))
    let chip = try chip(bar)
    editor.applyKeyboardTop(600)
    editor.layoutIfNeeded()
    XCTAssertTrue(editor.snippet.active)
    XCTAssertTrue(bar.leaves)
    XCTAssertFalse(chip.accessibilityActivate())
    spin(until: { !bar.shows })
    XCTAssertFalse(chip.accessibilityActivate())
    XCTAssertEqual(picked(editor), "i")
  }

  func testTheBarFollowsTheThemeTheFontAndTheWindow() throws {
    let editor = open()
    editor.window?.traitOverrides.preferredContentSizeCategory = .accessibilityLarge
    editor.applyKeyboardTop(300)
    try accept(editor, loop)
    let bar = try XCTUnwrap(bar(editor))
    let height = bar.bounds.height
    editor.setFont(family: nil, size: 30, lineHeight: 1.4)
    editor.layoutIfNeeded()
    // Higher on a phone. A Mac has no text size of the system.
    XCTAssertGreaterThanOrEqual(bar.bounds.height, height)
    XCTAssertEqual(bar.bounds.height, try XCTUnwrap(editor.suggestionOverlay).room())
    layout(editor, width: 600, height: 390)
    editor.applyKeyboardTop(200)
    editor.layoutIfNeeded()
    XCTAssertEqual(bar.frame.width, 600)
    XCTAssertEqual(bar.frame.maxY, 200)
    XCTAssertGreaterThanOrEqual(bar.bounds.height, height)
  }

  func testAnEditorWithoutCompletionsMakesNothing() {
    let editor = launch()
    editor.setInitialText("a")
    let recognizers = editor.gestureRecognizers?.count
    editor.focus()
    type("bc", editor)
    XCTAssertNil(editor.suggestionOverlay)
    XCTAssertNil(editor.textInput.decorationLayers.stops.sublayers)
    XCTAssertEqual(editor.gestureRecognizers?.count, recognizers)
    XCTAssertFalse(editor.stopTakes(.next))
  }
}

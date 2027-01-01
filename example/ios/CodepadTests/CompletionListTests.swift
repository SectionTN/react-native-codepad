import NitroModules
import UIKit
import XCTest

@testable import Codepad

/// The suggestion list through the real text input, its keys and its frames.
@MainActor
final class CompletionListTests: XCTestCase {
  private var events: [CompletionList] = []
  private var requests: [CompletionRequest?] = []

  private func open(_ text: String, provider: Bool = false) -> CodeEditorView {
    let editor = launch()
    editor.setInitialText(text)
    editor.setCompletions(CompletionConfig(enabled: true, provider: provider))
    listen(editor)
    editor.focus()
    editor.core.setSelection(anchor: text.utf16.count, head: text.utf16.count)
    editor.layoutIfNeeded()
    return editor
  }

  private func listen(_ editor: CodeEditorView) {
    events = []
    requests = []
    editor.onCompletions = { [weak self] in self?.events.append($0) }
    editor.onCompletionRequest = { [weak self] request, _ in self?.requests.append(request) }
  }

  /// Letters of the keyboard on the screen, or of a hardware one, with a frame after each.
  private func type(_ letters: String, _ editor: CodeEditorView, hardware: [UIKeyboardHIDUsage] = []) {
    for (i, letter) in letters.enumerated() {
      if !hardware.isEmpty { XCTAssertFalse(editor.textInput.pressed(hardware[i], modifiers: [])) }
      editor.textInput.insertText(String(letter))
      if !hardware.isEmpty { XCTAssertFalse(editor.textInput.released(hardware[i])) }
      editor.layoutIfNeeded()
    }
  }

  private func send(_ input: String, _ flags: UIKeyModifierFlags = [], to editor: CodeEditorView) throws {
    let commands = editor.textInput.keyCommands ?? []
    let command = try XCTUnwrap(commands.first { $0.input == input && $0.modifierFlags == flags }, "no command for the key")
    _ = editor.textInput.perform(command.action, with: command)
    editor.layoutIfNeeded()
  }

  /// Past the time in which a key may still be meant for the text.
  private func settle(_ seconds: TimeInterval = 0.1) {
    RunLoop.main.run(until: Date(timeIntervalSinceNow: seconds))
  }

  func testTypingSendsTheListWithThePlaceOfTheWord() throws {
    let editor = open("console ")
    let start = try XCTUnwrap(editor.latestFrame.caret)
    type("co", editor)
    XCTAssertEqual(events.map(\.open), [true], "one event, with the second letter")
    let list = try XCTUnwrap(events.first)
    XCTAssertEqual(list.rows.map(\.label), ["console"])
    XCTAssertEqual(list.selected, -1, "the keyboard on the screen highlights nothing")
    XCTAssertEqual(list.place.minX, start.minX, accuracy: 0.5)
    XCTAssertEqual(list.place.minY, start.minY, accuracy: 0.5)
    XCTAssertEqual(list.place.size, start.size)
    // The keyboard's backspace selects the letter first.
    type("n", editor)
    editor.textInput.selectedTextRange = CPTextRange(start: 10, end: 11)
    editor.textInput.deleteBackward()
    editor.layoutIfNeeded()
    XCTAssertEqual(events.last?.open, true)
    editor.textInput.setMarkedText("s", selectedRange: NSRange(location: 1, length: 0))
    editor.layoutIfNeeded()
    XCTAssertEqual(events.last?.open, false, "marked text closes it")
  }

  func testAnAcceptTellsTheInputDelegateAndIsOneUndo() {
    let editor = open("console ")
    type("co", editor)
    let recorder = DelegateRecorder()
    let keyboard = editor.textInput.inputDelegate
    editor.textInput.inputDelegate = recorder
    XCTAssertFalse(editor.acceptCompletion(1), "a row past the last event")
    XCTAssertEqual(recorder.calls, [])
    XCTAssertTrue(editor.acceptCompletion(0))
    XCTAssertEqual(editor.core.document.text(), "console console")
    XCTAssertTrue(recorder.calls.contains("textDidChange"), "the keyboard forgets the word it knew")
    XCTAssertTrue(recorder.calls.contains("selectionDidChange"))
    editor.textInput.inputDelegate = keyboard
    editor.layoutIfNeeded()
    XCTAssertEqual(events.last?.open, false)
    editor.undo()
    XCTAssertEqual(editor.core.document.text(), "console co")
  }

  func testEnterAcceptsFromAHardwareKeyboardAndIsANewLineFromTheScreen() throws {
    let screen = open("console ")
    type("co", screen)
    XCTAssertEqual(events.last?.open, true)
    settle()
    screen.textInput.insertText("\n")
    XCTAssertEqual(screen.core.document.text(), "console co\n")

    let command = open("console ")
    type("co", command, hardware: [.keyboardC, .keyboardO])
    XCTAssertEqual(events.last?.selected, 0, "keys highlight the first row")
    settle()
    try send("\r", to: command)
    XCTAssertEqual(command.core.document.text(), "console console")
    XCTAssertFalse((command.textInput.keyCommands ?? []).contains { $0.input == "\r" }, "Enter is free again")

    // Should UIKit send the key as a press and text instead.
    let text = open("console ")
    type("co", text, hardware: [.keyboardC, .keyboardO])
    settle()
    XCTAssertFalse(text.textInput.pressed(.keyboardReturnOrEnter, modifiers: []))
    text.textInput.insertText("\n")
    XCTAssertEqual(text.core.document.text(), "console console")
    // That Enter is used up, so the next one is of the screen, as long as a key may still wait for its text.
    type(" co", text)
    settle()
    text.textInput.insertText("\n")
    XCTAssertEqual(text.core.document.text(), "console console co\n")

    // A tap on the Enter of the screen after typing with keys, so the first row is highlighted.
    let mixed = open("console ")
    type("co", mixed, hardware: [.keyboardC, .keyboardO])
    XCTAssertEqual(events.last?.selected, 0)
    settle()
    mixed.textInput.insertText("\n")
    XCTAssertEqual(mixed.core.document.text(), "console co\n")
  }

  // UIKit sends these as text, since no command matches them.
  func testEnterAndTabWithAModifierKeepWhatTheyDoWithoutTheList() {
    for modifier in [UIKeyModifierFlags.shift, .alternate] {
      let editor = open("console ")
      type("co", editor, hardware: [.keyboardC, .keyboardO])
      settle()
      XCTAssertFalse(editor.textInput.pressed(.keyboardReturnOrEnter, modifiers: modifier))
      editor.textInput.insertText("\n")
      XCTAssertEqual(editor.core.document.text(), "console co\n")
    }
    let option = open("console ")
    type("co", option, hardware: [.keyboardC, .keyboardO])
    settle()
    XCTAssertFalse(option.textInput.pressed(.keyboardTab, modifiers: .alternate))
    option.textInput.insertText("\t")
    XCTAssertEqual(option.core.document.text(), "console co    ", "puts in one indent of four spaces")

    let screen = open("console ")
    type("co", screen)
    settle()
    screen.textInput.insertText("\t")
    XCTAssertEqual(screen.core.document.text(), "console console", "Tab of an iPad's keyboard on the screen accepts")
  }

  // A prediction may come as marked text, which closes the list and opens it again with the next letter.
  func testInlinePredictionsAreOffWhileTheListIsOffered() {
    let editor = launch()
    let input = editor.textInput
    editor.setSuggestions(.on)
    XCTAssertEqual(input.inlinePredictionType, .yes)
    editor.setCompletions(CompletionConfig(enabled: true))
    XCTAssertEqual(input.inlinePredictionType, .no)
    XCTAssertEqual(input.autocorrectionType, .yes, "autocorrection stays")
    editor.setSuggestions(.off)
    editor.setSuggestions(.on)
    XCTAssertEqual(input.inlinePredictionType, .no)
    editor.setCompletions(CompletionConfig())
    XCTAssertEqual(input.inlinePredictionType, .yes)
  }

  func testTheKeysOfTheListAreTakenOnlyWhileItIsOffered() throws {
    let editor = open("console ")
    let offered = editor.textInput.keyCommands?.count ?? 0
    try send(" ", .control, to: editor)
    XCTAssertEqual(events.last?.open, true, "Control and Space open it on an empty word")
    XCTAssertTrue(editor.textInput.pressed(.keyboardEscape, modifiers: []), "the list takes Escape")
    XCTAssertTrue(editor.textInput.released(.keyboardEscape), "and its end")
    editor.layoutIfNeeded()
    XCTAssertEqual(events.last?.open, false)
    XCTAssertFalse(editor.textInput.pressed(.keyboardEscape, modifiers: []), "the next one goes on")
    XCTAssertFalse(editor.textInput.released(.keyboardEscape))
    try send(UIKeyCommand.inputEscape, .alternate, to: editor)
    XCTAssertEqual(events.last?.open, true, "Option and Escape open it too")
    editor.setCompletions(CompletionConfig())
    XCTAssertEqual(editor.textInput.keyCommands?.count, offered - 2)
  }

  func testBlurClosesTheListOnceAndShowTakesTheFocusBack() {
    let editor = open("console ")
    type("co", editor)
    editor.blur()
    editor.layoutIfNeeded()
    editor.layoutIfNeeded()
    XCTAssertEqual(events.map(\.open), [true, false])
    // What the keyboard still sends opens nothing without the focus.
    editor.textInput.insertText(" con")
    editor.layoutIfNeeded()
    XCTAssertEqual(events.count, 2)
    editor.showCompletions()
    editor.layoutIfNeeded()
    XCTAssertTrue(editor.hasFocus)
    XCTAssertEqual(events.last?.open, true)
  }

  func testShowBringsTheCaretIntoViewBeforeTheFirstEvent() throws {
    let editor = open((0..<80).map { "line \($0)" }.joined(separator: "\n"))
    editor.scrollToLine(0, animated: false)
    editor.layoutIfNeeded()
    editor.showCompletions()
    editor.layoutIfNeeded()
    XCTAssertEqual(events.map(\.open), [true])
    let place = try XCTUnwrap(events.first?.place)
    XCTAssertTrue(CGRect(origin: .zero, size: editor.bounds.size).contains(place), "\(place)")
  }

  // The letter and the scroll that shows its line land in one frame, and the line has no layout before the draw.
  func testALetterTypedOutOfViewOpensTheList() {
    let editor = open((0..<80).map { "line \($0)" }.joined(separator: "\n") + "\n")
    editor.scrollToLine(0, animated: false)
    editor.layoutIfNeeded()
    editor.textInput.insertText("l")
    editor.textInput.insertText("i")
    editor.layoutIfNeeded()
    XCTAssertEqual(events.map(\.open), [true])
    editor.scrollToLine(0, animated: false)
    editor.layoutIfNeeded()
    XCTAssertEqual(events.map(\.open), [true, false], "a scroll away closes it")
  }

  /// An open list in an editor at `origin` of a page of 300 by 200 points, scrolled to `offset`.
  private func openOnPage(origin: CGPoint = .zero, offset: CGPoint = .zero) throws -> (UIScrollView, CodeEditorView) {
    let editor = open("console ")
    let window = try XCTUnwrap(editor.window)
    let page = UIScrollView(frame: window.bounds)
    page.contentInsetAdjustmentBehavior = .never
    page.contentSize = CGSize(width: 2000, height: 2000)
    let controller = UIViewController()
    controller.view = page
    window.rootViewController = controller
    editor.frame = CGRect(origin: origin, size: CGSize(width: 300, height: 200))
    page.addSubview(editor)
    page.contentOffset = offset
    window.layoutIfNeeded()
    editor.focus()
    type("co", editor)
    XCTAssertEqual(events.last?.open, true)
    return (page, editor)
  }

  private func scroll(_ page: UIScrollView, to offset: CGPoint) {
    page.contentOffset = offset
    page.window?.layoutIfNeeded()
  }

  func testAPageThatScrollsTheEditorAwayClosesTheList() throws {
    for away in [CGPoint(x: 0, y: 400), CGPoint(x: 400, y: 0)] {
      let (page, _) = try openOnPage()
      scroll(page, to: CGPoint(x: 5, y: 5))
      XCTAssertEqual(events.last?.open, true, "the caret is still in view")
      scroll(page, to: away)
      XCTAssertEqual(events.last?.open, false, "\(away)")
    }
  }

  func testAPageThatScrollsTheCaretUnderTheKeyboardClosesTheList() throws {
    let (page, editor) = try openOnPage(origin: CGPoint(x: 0, y: 300), offset: CGPoint(x: 0, y: 250))
    editor.setScrollEnabled(false)
    editor.setAvoidKeyboard(true)
    editor.applyKeyboardTop(120)
    page.window?.layoutIfNeeded()
    scroll(page, to: CGPoint(x: 0, y: 240))
    XCTAssertEqual(events.last?.open, true, "the caret is still above it")
    scroll(page, to: CGPoint(x: 0, y: 150))
    XCTAssertEqual(events.last?.open, false)
  }

  func testAnEditorThatLeavesClosesItsListAndADroppedOneCallsNobody() {
    let leaving = open("console ")
    type("co", leaving)
    leaving.window?.rootViewController = UIViewController()
    spin(until: { events.last?.open == false })
    XCTAssertEqual(events.map(\.open), [true, false])

    let dropped = open("console ", provider: true)
    type("co", dropped)
    XCTAssertEqual(events.count, 1)
    dropped.window?.rootViewController = UIViewController()
    dropped.close()
    settle(0.3)
    XCTAssertEqual(events.count, 1)
    XCTAssertEqual(requests.count, 0)
  }

  // The way of an app's props, answers and calls, without React.
  func testTheBindingTakesAnEmptyAnswerRefusesNaNAndIsSilentOnceDropped() throws {
    let hybrid = HybridCodeEditorView()
    var asked: [Double] = []
    var lists: [(open: Bool, loading: Bool, labels: [String])] = []
    var accepted: [Bool] = []
    hybrid.initialValue = ""
    hybrid.completions = NativeCompletionOptions(
      enabled: true, builtIn: false, provider: true, triggerCharacters: "", minLength: 2, display: .none,
      labels: NativeCompletionLabels(loading: "", empty: "", counts: [], kinds: [], next: "", done: ""))
    hybrid.onCompletionRequest = { asked.append($0.id) }
    hybrid.onCompletionsChange = { lists.append(($0.open, $0.loading, $0.rows.map(\.label))) }
    hybrid.afterUpdate()
    let editor = try XCTUnwrap(hybrid.view as? CodeEditorView)
    let window = try XCTUnwrap(launch().window)
    editor.frame = window.bounds
    window.addSubview(editor)
    editor.focus()

    // Opened by hand, then an answer with no items, whose buffer has 0 bytes.
    editor.showCompletions()
    spin(until: { asked.count == 1 })
    editor.layoutIfNeeded()
    XCTAssertEqual(lists.last?.loading, true)
    try hybrid.answerCompletions(id: asked[0], items: ArrayBuffer.allocate(size: 0), text: "", incomplete: false)
    spin(until: { lists.last?.loading == false })
    XCTAssertEqual(lists.last?.open, true)
    XCTAssertEqual(lists.last?.labels, [])

    type("co", editor)
    spin(until: { asked.count == 2 })
    let item: [Int32] = [5, -1, -1, -1, -1, 0, 0, -1, -1, 0]
    let buffer = try ArrayBuffer.copy(data: item.withUnsafeBytes { Data($0) })
    try hybrid.answerCompletions(id: try XCTUnwrap(asked.last), items: buffer, text: "count", incomplete: false)
    spin(until: { lists.last?.labels == ["count"] })
    XCTAssertEqual(lists.last?.labels, ["count"])
    for index in [Double.nan, 0.5] {
      _ = try hybrid.acceptCompletion(index: index).then { accepted.append($0) }
      _ = try hybrid.selectCompletion(index: index)
    }
    spin(until: { accepted.count == 2 })
    XCTAssertEqual(accepted, [false, false])
    XCTAssertEqual(editor.core.document.text(), "co")

    type(" de", editor)
    spin(until: { asked.count == 3 })
    XCTAssertEqual(asked.count, 3)
    let sent = lists.count
    hybrid.onDropView()
    editor.removeFromSuperview()
    settle(0.3)
    XCTAssertEqual(asked.count, 3, "nobody hears that the request is over")
    XCTAssertEqual(lists.count, sent)
  }
}

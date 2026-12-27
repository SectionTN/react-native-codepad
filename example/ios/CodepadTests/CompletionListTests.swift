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

  func testAPageThatScrollsTheEditorAwayClosesTheList() throws {
    let editor = open("console ")
    let window = try XCTUnwrap(editor.window)
    let page = UIScrollView(frame: window.bounds)
    page.contentInsetAdjustmentBehavior = .never
    page.contentSize = CGSize(width: 300, height: 2000)
    let controller = UIViewController()
    controller.view = page
    window.rootViewController = controller
    editor.frame = CGRect(x: 0, y: 0, width: 300, height: 200)
    page.addSubview(editor)
    window.layoutIfNeeded()
    editor.focus()
    type("co", editor)
    XCTAssertEqual(events.last?.open, true)
    page.contentOffset.y = 5
    window.layoutIfNeeded()
    XCTAssertEqual(events.last?.open, true, "the caret is still in view")
    page.contentOffset.y = 400
    window.layoutIfNeeded()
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
}

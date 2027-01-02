import UIKit
import XCTest

@testable import Codepad

@MainActor
final class KeyboardInsetTests: XCTestCase {
  func testTrackerFollowsThePropAndTheAttachment() {
    let editor = launch()
    guard let window = editor.window else { return XCTFail("no window") }
    XCTAssertNil(editor.keyboardTracker)
    editor.setAvoidKeyboard(true)
    XCTAssertNotNil(editor.keyboardTracker)
    editor.removeFromSuperview()
    XCTAssertNil(editor.keyboardTracker)
    window.addSubview(editor)
    XCTAssertNotNil(editor.keyboardTracker)
    editor.setAvoidKeyboard(false)
    XCTAssertNil(editor.keyboardTracker)
  }

  // The window's own keyboard layout guide can hold a zero frame, which read as a keyboard over the whole view and
  // pinned every caret reveal to the top row.
  func testAStartedTrackerReadsNoOverlapWithoutAKeyboard() {
    let editor = launch(height: 300)
    editor.setAvoidKeyboard(true)
    XCTAssertEqual(editor.keyboardInset, 0)
  }

  func testKeyboardInsetExtendsTheScrollRangeAndLeavesTheContentSizeAlone() {
    let editor = launch(height: 400)
    editor.setAvoidKeyboard(true)
    var sizes: [CGSize] = []
    editor.onContentSizeChange = { sizes.append($0) }
    let text = (0..<50).map { "line \($0)" }.joined(separator: "\n")
    editor.setInitialText(text)
    editor.core.setSelection(anchor: text.utf16.count, head: text.utf16.count)
    layout(editor, height: 400)
    editor.focus()
    draw(editor)
    editor.scrollToLine(49, animated: false)
    draw(editor)
    let before = editor.contentOffset.y
    XCTAssertEqual(before, editor.contentSize.height - 400, accuracy: 0.5, "scrolled to the end")
    // The inset extends the range by its height and the reveal moves the caret row above the keyboard.
    editor.applyKeyboardTop(editor.convert(editor.bounds, to: nil).maxY - 300)
    draw(editor)
    XCTAssertEqual(editor.contentOffset.y - before, 300, accuracy: 1)
    XCTAssertEqual(sizes.count, 1, "content size excludes the keyboard inset")
    editor.applyKeyboardTop(.greatestFiniteMagnitude)
    draw(editor)
    XCTAssertEqual(editor.contentOffset.y, before, accuracy: 1, "the scroll clamps back to the end")
    XCTAssertEqual(sizes.count, 1)
  }

  func testOverlapIsMeasuredInTheEditorsCoordinates() {
    let editor = launch(height: 300)
    editor.setAvoidKeyboard(true)
    editor.frame = CGRect(x: 0, y: 0, width: 300, height: 200)
    // A 300 pt keyboard over a 300 pt window: the editor ends 100 pt above the window bottom, so 200 pt overlap.
    editor.applyKeyboardTop(0)
    XCTAssertEqual(editor.keyboardInset, 200)
    editor.applyKeyboardTop(300)
    XCTAssertEqual(editor.keyboardInset, 0)
  }

  // A bar under the editor opens or closes while the keyboard stays.
  func testTheInsetFollowsAResizeOfTheEditor() {
    let editor = launch(height: 300)
    editor.setAvoidKeyboard(true)
    editor.applyKeyboardTop(editor.convert(editor.bounds, to: nil).maxY - 200)
    XCTAssertEqual(editor.keyboardInset, 200)
    for (height, inset) in [(250, 150), (300, 200), (80, 0), (300, 200)] as [(CGFloat, CGFloat)] {
      editor.frame.size.height = height
      editor.layoutIfNeeded()
      XCTAssertEqual(editor.keyboardInset, inset, "\(height) high")
    }
  }

  // UIKit lays the guide out after the keyboard's animation block, so only the notification's duration and curve can
  // give the frames in between.
  func testTheInsetFollowsTheKeyboardWhileItAnimates() {
    let editor = launch(height: 400)
    editor.setAvoidKeyboard(true)
    defer { editor.setAvoidKeyboard(false) }
    guard let window = editor.window, let space = window.windowScene?.screen.coordinateSpace else {
      return XCTFail("no window")
    }
    let end = window.convert(CGRect(x: 0, y: 200, width: 300, height: 200), to: space)
    NotificationCenter.default.post(
      name: UIResponder.keyboardWillChangeFrameNotification, object: nil,
      userInfo: [
        UIResponder.keyboardAnimationDurationUserInfoKey: 2.0,
        UIResponder.keyboardAnimationCurveUserInfoKey: 7,
        UIResponder.keyboardFrameEndUserInfoKey: NSValue(cgRect: end),
      ])
    // A long animation, so a slow main thread still samples it in flight: the guide never moves without a keyboard.
    spin(until: { editor.keyboardInset > 0 }, timeout: 1.5)
    XCTAssertGreaterThan(editor.keyboardInset, 0)
    XCTAssertLessThan(editor.keyboardInset, 200)
  }
}

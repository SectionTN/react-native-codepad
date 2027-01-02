import Foundation
import XCTest

@testable import Codepad

final class GestureMachineTests: XCTestCase {
  private final class RecordingHost: GestureHost {
    var calls: [String] = []
    var selected: ClosedRange<Int>? = nil
    var caret = false
    var presses: [String] = []

    var gap: ClosedRange<CGFloat>? = nil
    func pressBegan() { presses.append("began") }
    func pressEnded() { presses.append("ended") }
    func offsetAt(x: CGFloat, y: CGFloat) -> Int { Int(x) }
    func inGap(x: CGFloat, y: CGFloat) -> Bool { gap?.contains(y) ?? false }
    func insideSelection(_ offset: Int) -> Bool { selected?.contains(offset) ?? false }
    func caretHit(x: CGFloat, y: CGFloat) -> Bool { caret }
    func placeCaret(_ offset: Int) { calls.append("caret \(offset)") }
    func selectWord(_ offset: Int) { calls.append("word \(offset)") }
    func selectLine(_ offset: Int) { calls.append("line \(offset)") }
    func beginLoupe(x: CGFloat, y: CGFloat) { calls.append("loupe begin \(Int(x))") }
    func moveLoupe(x: CGFloat, y: CGFloat) { calls.append("loupe move \(Int(x))") }
    func endLoupe() { calls.append("loupe end") }
    func showMenu() { calls.append("menu") }
    func yieldToScroll() { calls.append("yield") }
    func postLongPress(delay: TimeInterval) { calls.append("timer \(delay)") }
    func cancelLongPress() { calls.append("cancel") }
  }

  private let config = GestureMachine.Config(touchSlop: 8, doubleTapSlop: 40, doubleTapTimeout: 0.3, longPressTimeout: 0.4)

  private func tap(_ m: GestureMachine, _ x: CGFloat, _ y: CGFloat, at time: TimeInterval) {
    m.down(x: x, y: y, time: time)
    m.up(x: x, y: y, time: time + 0.05)
  }

  func testTapOrLongPressInAGapLeavesTheCaret() {
    let h = RecordingHost()
    h.gap = 20...40
    let m = GestureMachine(host: h, config: config)
    tap(m, 100, 30, at: 0)
    m.down(x: 100, y: 30, time: 1)
    m.longPress()
    m.up(x: 100, y: 30, time: 1.6)
    XCTAssertEqual(h.calls, ["timer 0.4", "cancel", "timer 0.4", "cancel"])
  }

  func testTapPlacesTheCaret() {
    let h = RecordingHost()
    let m = GestureMachine(host: h, config: config)
    m.down(x: 100, y: 10, time: 0)
    m.move(x: 103, y: 12, time: 0.02)
    m.up(x: 103, y: 12, time: 0.05)
    XCTAssertEqual(h.calls, ["timer 0.4", "cancel", "caret 103"])
  }

  func testSecondTapInsideTheWindowSelectsTheWord() {
    let h = RecordingHost()
    let m = GestureMachine(host: h, config: config)
    tap(m, 100, 10, at: 0)
    XCTAssertEqual(h.calls.last, "caret 100")
    tap(m, 105, 12, at: 0.2)
    XCTAssertEqual(h.calls.last, "word 105")
    tap(m, 105, 12, at: 1.0)
    XCTAssertEqual(h.calls.last, "caret 105")
    tap(m, 180, 12, at: 1.1)
    XCTAssertEqual(h.calls.last, "caret 180")
  }

  // A list in front of the text takes the first half of a double tap and can be gone before the second.
  func testTheSecondHalfOfADoubleTapThatBeganOnAListDoesNothing() {
    func after(_ act: (GestureMachine) -> Void) -> [String] {
      let h = RecordingHost()
      let m = GestureMachine(host: h, config: config)
      m.tapTaken(x: 100, y: 10, time: 1)
      act(m)
      return h.calls.filter { $0 != "timer 0.4" && $0 != "cancel" }
    }
    XCTAssertEqual(after { tap($0, 139, 10, at: 1.29) }, [], "it comes up after the 0.3 s")
    XCTAssertEqual(after { tap($0, 139, 10, at: 1.31) }, ["caret 139"], "too late")
    XCTAssertEqual(after { tap($0, 141, 10, at: 1.1) }, ["caret 141"], "too far")
    let third = after {
      tap($0, 100, 10, at: 1.1)
      tap($0, 100, 10, at: 1.4)
    }
    XCTAssertEqual(third, ["caret 100"])
    let scroll = after {
      $0.down(x: 100, y: 10, time: 1.1)
      $0.move(x: 100, y: 50, time: 1.15)
    }
    XCTAssertEqual(scroll, ["yield"])
    let long = after {
      $0.down(x: 100, y: 10, time: 1.1)
      $0.longPress()
    }
    XCTAssertEqual(long, ["caret 100", "loupe begin 100"])
  }

  func testTripleTapSelectsTheLine() {
    let h = RecordingHost()
    let m = GestureMachine(host: h, config: config)
    tap(m, 100, 10, at: 0)
    tap(m, 102, 10, at: 0.2)
    tap(m, 104, 10, at: 0.4)
    XCTAssertEqual(h.calls.last, "line 104")
    tap(m, 104, 10, at: 0.6)
    XCTAssertEqual(h.calls.last, "caret 104")
  }

  func testTapOnTheCaretOrInsideTheSelectionOpensTheMenu() {
    let h = RecordingHost()
    h.caret = true
    let m = GestureMachine(host: h, config: config)
    tap(m, 100, 10, at: 0)
    XCTAssertEqual(h.calls, ["timer 0.4", "cancel", "menu"])
    let selected = RecordingHost()
    selected.selected = 90...120
    tap(GestureMachine(host: selected, config: config), 100, 10, at: 0)
    XCTAssertEqual(selected.calls, ["timer 0.4", "cancel", "menu"])
  }

  func testDragLeavesTheGestureToTheScrollView() {
    let h = RecordingHost()
    let m = GestureMachine(host: h, config: config)
    m.down(x: 100, y: 100, time: 0)
    m.move(x: 100, y: 95, time: 0.01)
    XCTAssertFalse(h.calls.contains("yield"))
    m.move(x: 100, y: 80, time: 0.02)
    m.move(x: 100, y: 60, time: 0.03)
    m.up(x: 100, y: 60, time: 0.04)
    XCTAssertEqual(h.calls, ["timer 0.4", "cancel", "yield", "cancel"])
  }

  func testLongPressBeginsTheLoupeAndTheCaretFollowsTheFinger() {
    let h = RecordingHost()
    let m = GestureMachine(host: h, config: config)
    m.down(x: 100, y: 10, time: 0)
    m.longPress()
    XCTAssertEqual(h.calls, ["timer 0.4", "caret 100", "loupe begin 100"])
    m.move(x: 104, y: 10, time: 0.5)
    m.move(x: 130, y: 10, time: 0.52)
    m.up(x: 130, y: 10, time: 0.6)
    XCTAssertEqual(
      Array(h.calls.dropFirst(3)), ["caret 104", "loupe move 104", "caret 130", "loupe move 130", "cancel", "loupe end", "menu"])
  }

  func testCancelEndsALoupe() {
    let h = RecordingHost()
    let m = GestureMachine(host: h, config: config)
    m.down(x: 100, y: 10, time: 0)
    m.longPress()
    m.cancel()
    XCTAssertEqual(Array(h.calls.suffix(2)), ["cancel", "loupe end"])
    tap(m, 100, 10, at: 1.0)
    XCTAssertEqual(h.calls.last, "caret 100")
  }

  func testAPressThatBeginsInTimeAndNearATakenTapRepeatsIt() {
    let m = GestureMachine(host: RecordingHost(), config: config)
    XCTAssertFalse(m.tapRepeats(x: 100, y: 10, time: 0))
    m.tapTaken(x: 100, y: 10, time: 1)
    XCTAssertTrue(m.tapRepeats(x: 130, y: 10, time: 1.2))
    XCTAssertFalse(m.tapRepeats(x: 150, y: 10, time: 1.2), "another place")
    XCTAssertFalse(m.tapRepeats(x: 100, y: 10, time: 1.4), "later")
  }

  func testAPressHasABeginningAndOneEnd() {
    let ends: [(String, (GestureMachine) -> Void)] = [
      ("a tap", { $0.up(x: 100, y: 10, time: 0.05) }),
      ("a cancel", { $0.cancel() }),
      ("a scroll", { m in
        m.move(x: 200, y: 10, time: 0.05)
        m.up(x: 200, y: 10, time: 0.1)
      }),
      ("a long press", { m in
        m.longPress()
        m.up(x: 100, y: 10, time: 1)
      }),
    ]
    for (how, end) in ends {
      let h = RecordingHost()
      let m = GestureMachine(host: h, config: config)
      XCTAssertFalse(m.pressed)
      m.down(x: 100, y: 10, time: 0)
      XCTAssertTrue(m.pressed, how)
      XCTAssertEqual(h.presses, ["began"], how)
      end(m)
      XCTAssertFalse(m.pressed, how)
      // The recognizer resets the machine after each touch.
      m.cancel()
      XCTAssertEqual(h.presses, ["began", "ended"], how)
    }
  }
}

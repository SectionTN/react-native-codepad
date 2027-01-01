import XCTest

@testable import Codepad

final class KeyboardInsetTests: XCTestCase {
  func testOverlapIsTheViewBandUnderTheKeyboard() {
    XCTAssertEqual(KeyboardInset.overlap(viewBottomInWindow: 800, windowHeight: 900, keyboardTop: 600), 200)
    XCTAssertEqual(KeyboardInset.overlap(viewBottomInWindow: 800, windowHeight: 900, keyboardTop: 850), 0)
    XCTAssertEqual(KeyboardInset.overlap(viewBottomInWindow: 800, windowHeight: 900, keyboardTop: 950), 0)
    XCTAssertEqual(KeyboardInset.overlap(viewBottomInWindow: 900, windowHeight: 900, keyboardTop: 600), 300)
    XCTAssertEqual(KeyboardInset.overlap(viewBottomInWindow: 500, windowHeight: 900, keyboardTop: 900), 0)
    // A keyboard frame below the window counts as the window bottom.
    XCTAssertEqual(KeyboardInset.overlap(viewBottomInWindow: 950, windowHeight: 900, keyboardTop: 1200), 50)
  }

  func testTheKeyboardIsUpOnlyAboveWhereTheGuideRests() {
    XCTAssertFalse(KeyboardInset.isUp(keyboardTop: 866, restingTop: 866))
    XCTAssertFalse(KeyboardInset.isUp(keyboardTop: .greatestFiniteMagnitude, restingTop: 866))
    XCTAssertTrue(KeyboardInset.isUp(keyboardTop: 600, restingTop: 866))
  }

  func testAKeyboardCountsAsDockedOnlyWithRoomForItsKeysAboveTheSafeArea() {
    func docked(_ rest: CGFloat) -> Bool { KeyboardInset.docked(Keyboard(now: 0, rest: rest), bar: 34) }
    XCTAssertTrue(docked(336), "a phone's keyboard")
    XCTAssertFalse(docked(34), "one that floats leaves the guide at rest")
    XCTAssertFalse(docked(34 + 69), "the shortcut bar of an iPad")
    XCTAssertFalse(docked(34 + 120), "exactly 120 above the safe area")
    XCTAssertTrue(docked(34 + 121))
  }

  // The text over a strip would jump by 42 in one frame of the keyboard.
  func testTheRoomOfAStripGrowsWithTheKeyboardAndIsWholeOnceItIsDocked() {
    func room(_ now: CGFloat) -> CGFloat { KeyboardInset.roomOnKeyboard(Keyboard(now: now), bar: 34, strip: 42) }
    XCTAssertEqual([0, 34, 112, 113, 154, 336].map(room), [0, 0, 0, 1, 42, 42])
  }

  func testTheCaretStaysOverTheAppsBarAndTheStrip() {
    func floor(_ top: CGFloat, strip: CGFloat) -> CaretFloor? {
      KeyboardInset.caretFloor(keyboardTop: top, restingTop: 766, offset: 50, strip: strip)
    }
    XCTAssertNil(floor(766, strip: 0), "nothing in the way")
    XCTAssertNil(floor(.greatestFiniteMagnitude, strip: 0), "no keyboard to follow")
    XCTAssertEqual(floor(464, strip: 0)?.limit, 414, "a keyboard with the app's bar")
    XCTAssertEqual(floor(464, strip: 42)?.limit, 372, "a strip on both")
    XCTAssertEqual(floor(766, strip: 42)?.limit, 674, "a strip over the home indicator")
  }

  // Window points of a screen of 800 with a home indicator of 34.
  private func end(_ top: CGFloat, height: CGFloat) -> CGFloat? {
    let frame = CGRect(x: 0, y: top, width: 400, height: height)
    return KeyboardInset.endTop(of: frame, windowHeight: 800, restingTop: 766)
  }

  func testAKeyboardRestsAtItsEndFrameUnlessItFloatsOrLeaves() {
    XCTAssertEqual(end(464, height: 336), 464)
    XCTAssertEqual(end(800, height: 336), 766, "one that leaves the screen")
    XCTAssertNil(end(300, height: 260), "one that floats over the text")
    XCTAssertEqual(end(500, height: 500), 500, "a window that ends above the bottom of the screen")
  }

  private var guide = KeyboardGuide()

  // Where the keyboard is, and where it will rest.
  private func seen() -> [CGFloat] { [guide.top, guide.rest] }

  func testAKeyboardIsKnownFromTheStartAndWhereItRestsBeforeItMoves() {
    guide.settle(at: 464, windowHeight: 800)
    XCTAssertEqual(seen(), [464, 464], "up before the editor came")
    guide.settle(at: 766, windowHeight: 800)
    guide.willRest(at: 464)
    XCTAssertEqual(seen(), [766, 464])
    guide.rides(at: 600)
    XCTAssertEqual(seen(), [600, 464])
    guide.settle(at: 464, windowHeight: 800)
    XCTAssertEqual(seen(), [464, 464])
  }

  func testAFingerThatPullsTheKeyboardLeavesItsRestWhereItWas() {
    guide.settle(at: 464, windowHeight: 800)
    XCTAssertTrue(guide.moved(to: 520, windowHeight: 800))
    XCTAssertEqual(seen(), [520, 464])
    XCTAssertTrue(guide.moved(to: 464, windowHeight: 800), "and back")
    XCTAssertEqual(seen(), [464, 464])
    XCTAssertFalse(guide.moved(to: 464, windowHeight: 800), "nothing new")
    // A window of another size, or a keyboard that grew, comes to rest there.
    XCTAssertTrue(guide.moved(to: 500, windowHeight: 900))
    XCTAssertEqual(seen(), [500, 500])
    XCTAssertTrue(guide.moved(to: 420, windowHeight: 900))
    XCTAssertEqual(seen(), [420, 420])
  }

  // Its lift told nobody, so a list that opens must not stand on a keyboard that is gone.
  func testAListThatOpensReadsTheKeyboardAnew() {
    guide.settle(at: 464, windowHeight: 800)
    guide.moved(to: 766, windowHeight: 800)
    XCTAssertEqual(seen(), [766, 464])
    XCTAssertTrue(guide.refresh(at: 766, windowHeight: 800))
    XCTAssertEqual(seen(), [766, 766])
    XCTAssertFalse(guide.refresh(at: 766, windowHeight: 800))
  }
}

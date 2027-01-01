import CoreGraphics
import XCTest

@testable import Codepad

final class SuggestionLayoutTests: XCTestCase {
  // A phone of 400 by 800 with a status bar and a home indicator.
  private func free(
    _ keyboard: Keyboard = Keyboard(), offset: CGFloat = 0,
    safe: SuggestionArea = SuggestionArea(left: 0, top: 60, right: 400, bottom: 766)
  ) -> SuggestionArea {
    SuggestionLayout.freeArea(safe: safe, height: 800, keyboard: keyboard, offset: offset)
  }

  func testTheListStaysOffTheSafeAreasTheKeyboardAndTheAppsBar() {
    XCTAssertEqual(free(), SuggestionArea(left: 0, top: 60, right: 400, bottom: 766))
    let side = SuggestionArea(left: 59, top: 0, right: 741, bottom: 779)
    XCTAssertEqual(free(safe: side), side, "a phone on its side")
    XCTAssertEqual(free(Keyboard(now: 336)).bottom, 464, "the keyboard covers the home indicator")
    XCTAssertEqual(free(Keyboard(now: 336), offset: 50).bottom, 414, "the app's bar on the keyboard")
    XCTAssertEqual(free(Keyboard(now: 34)).bottom, 766, "a guide at rest")
  }

  func testTheStripGoesDownWithTheKeyboardAndIsGoneWithIt() {
    func left(_ now: CGFloat) -> CGFloat { SuggestionLayout.shareLeft(Keyboard(now: now), bar: 34, from: 334) }
    XCTAssertEqual([334, 184, 34, 0].map(left), [1, 0.5, 0, 0])
    XCTAssertEqual(SuggestionLayout.shareLeft(Keyboard(now: 34), bar: 34, from: 34), 0, "a keyboard gone before")
  }

  func testTheHighlightGlidesToTheNextRowAndJumpsAroundTheEnds() {
    XCTAssertTrue(SuggestionLayout.glides(from: 3, to: 4, count: 9))
    XCTAssertFalse(SuggestionLayout.glides(from: 8, to: 0, count: 9))
    XCTAssertFalse(SuggestionLayout.glides(from: 0, to: 8, count: 9))
    XCTAssertTrue(SuggestionLayout.glides(from: 1, to: 0, count: 2), "the two rows are next to each other")
    XCTAssertFalse(SuggestionLayout.glides(from: -1, to: 0, count: 9), "there was none")
  }

  func testAnEdgeFadesWhereMoreFollowsAndNeverOverTheHighlight() {
    func fade(_ hidden: CGFloat, highlight: CGFloat? = nil) -> CGFloat {
      SuggestionLayout.fade(hidden: hidden, length: 14, highlight: highlight)
    }
    XCTAssertEqual(fade(0), 0, "the end of the list")
    XCTAssertEqual(fade(-20), 0, "a bounce")
    XCTAssertEqual(fade(300), 14)
    XCTAssertEqual(fade(5), 5, "the last points of a scroll")
    XCTAssertEqual(fade(300, highlight: 0), 0, "the highlighted row at the edge")
    XCTAssertEqual(fade(300, highlight: -28), 0, "one that is scrolled out")
    XCTAssertEqual(fade(300, highlight: 14), 14, "the row next to it")
  }
}

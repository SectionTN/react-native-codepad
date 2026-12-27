import CoreGraphics
import XCTest

@testable import Codepad

final class PopupColorsTests: XCTestCase {
  func testABundleWithFewerKindsGivesTheOthersItsLastBadge() {
    let black = CGColor(gray: 0, alpha: 1)
    let badges = ["f", "m", ""].map { KindBadge(letter: $0, color: "#112233", selectedColor: "#445566", fill: "#11223329") }
    let old = PopupColors(
      background: black, foreground: black, selectedForeground: black, detail: black, selectedDetail: black, border: black,
      selected: black, match: black, selectedMatch: black, badges: badges)
    XCTAssertEqual(old.badge(.method).letter, "m")
    XCTAssertEqual(old.badge(.keyword).letter, "")
  }

  func testASquareThatIsNoColorIsClearInsteadOfHidingTheRow() {
    let badge = KindBadge(letter: "f", color: "#112233", selectedColor: "#445566", fill: "none")
    XCTAssertEqual(badge.fill.alpha, 0)
    XCTAssertEqual(badge.color, ThemeColors.parse(css: "#112233"))
    XCTAssertEqual(badge.selectedColor, ThemeColors.parse(css: "#445566"))
  }
}

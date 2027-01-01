import CoreGraphics
import XCTest

@testable import Codepad

final class SuggestionStyleTests: XCTestCase {
  private func style(_ font: CGFloat, _ scale: CGFloat = 1, touch: Bool = false) -> SuggestionStyle {
    SuggestionStyle(fontSize: font, textScale: scale, touch: touch)
  }

  func testARowIsAsHighAsAFingerNeedsAndGrowsWithTheLabel() {
    func heights(_ font: CGFloat, _ scale: CGFloat = 1) -> [CGFloat] {
      [false, true].map { style(font, scale, touch: $0).rowHeight }
    }
    XCTAssertEqual(heights(14), [28, 40])
    XCTAssertEqual(heights(28), [36, 40], "a big font")
    XCTAssertEqual(heights(28, 2), [47, 47], "a big font for a person with large text")
  }

  func testAChipIsHigherOnlyWhereItsLabelWouldBeCut() {
    func heights(_ font: CGFloat, _ scale: CGFloat) -> [CGFloat] {
      let style = style(font, scale)
      return [style.chipHeight, style.stripHeight]
    }
    XCTAssertEqual(heights(14, 1), [32, 42])
    XCTAssertEqual(heights(28, 1), [32, 42])
    XCTAssertEqual(heights(28, 2), [43, 53])
  }

  func testALabelStaysReadableInATinyEditorFontAndGrowsWithTheTextSizeOfTheSystem() {
    func sizes(_ font: CGFloat, _ scale: CGFloat = 1) -> [CGFloat] {
      let style = style(font, scale)
      return [style.labelSize, style.smallSize]
    }
    XCTAssertEqual(sizes(6), [12, 10])
    XCTAssertEqual(sizes(14), [14, 12])
    XCTAssertEqual(sizes(40), [20, 18])
    XCTAssertEqual(sizes(28, 2), [28, 26], "large text")
    XCTAssertEqual(sizes(14, 2), [14, 12], "the editor did not grow")
    XCTAssertEqual(sizes(60, 3), [40, 38], "more than twice")
    XCTAssertEqual(sizes(14, 0.5), [12, 10], "small text")
    XCTAssertEqual([12, 20].map { style($0).badge }, [20, 26])
  }

  func testAScreenReaderHearsTheLabelTheKindAndTheDetail() {
    let kinds = (0...CompletionKind.text.rawValue).map { "kind \($0)" }.dropLast() + [""]
    let labels = CompletionLabels(kinds: Array(kinds))
    func name(_ kind: CompletionKind, _ detail: String) -> String {
      let row = CompletionRow(
        id: 1, source: .provider, kind: kind, index: 0, label: "retry", detail: detail, matched: [])
      return SuggestionText.name(row, labels)
    }
    XCTAssertEqual(name(.function, "net.js"), "retry, kind 0, net.js")
    XCTAssertEqual(name(.keyword, ""), "retry, kind 8")
    XCTAssertEqual(name(.text, ""), "retry")
  }
}

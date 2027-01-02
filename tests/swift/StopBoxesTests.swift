import CoreGraphics
import CoreText
import XCTest

@testable import Codepad

final class StopBoxesTests: XCTestCase {
  /// Lines of letters 10.3 wide in rows of 20, of which `perRow` fit in one.
  private final class Page: RowGeometry {
    let lines: [String]
    let perRow: Int
    let viewHeight: Int
    let rowHeight = 20
    let spaceWidth: CGFloat = 10.3
    let originX: CGFloat = 8

    init(_ text: String, perRow: Int = 1000, viewHeight: Int = 1000) {
      lines = text.components(separatedBy: "\n")
      self.perRow = perRow
      self.viewHeight = viewHeight
    }

    func lineStart(_ line: Int) -> Int { lines.prefix(line).reduce(0) { $0 + $1.utf16.count + 1 } }
    func lineAt(_ offset: Int) -> Int { lines.indices.last { lineStart($0) <= offset } ?? 0 }
    func lineLength(_ line: Int) -> Int { lines[line].utf16.count }
    func lineTop(_ line: Int) -> Int { (0..<line).reduce(0) { $0 + rowCount($1) * rowHeight } }
    func rowCount(_ line: Int) -> Int { max(1, (lineLength(line) + perRow - 1) / perRow) }

    func rowSpans(line: Int, from: Int, to: Int, _ out: (Int, CGFloat, CGFloat) -> Void) {
      for row in (from / perRow)...(to / perRow) {
        let start = row == from / perRow ? from % perRow : 0
        let end = row == to / perRow ? to % perRow : perRow
        out(row, CGFloat(start) * spaceWidth, CGFloat(end) * spaceWidth)
      }
    }
  }

  // 16 high letters with 2 above and below them.
  private let metrics = RowMetrics(
    font: CTFontCreateWithName("Menlo" as CFString, 14, nil), lineHeight: 20 / 14, tabSize: 4)

  private func stop(_ start: Int, _ end: Int, current: Bool = false, last: Bool = false) -> SnippetStop {
    SnippetStop(range: .init(start: start, end: end), current: current, copy: false, last: last)
  }

  private func boxes(
    _ page: Page, _ stops: [SnippetStop], window: (Int, Int) = (0, 1000), firstLine: Int = 0,
    rowEnd: CGFloat = 1000, scale: CGFloat = 2
  ) -> [StopBox] {
    var out: [StopBox] = []
    StopBoxes.forEach(
      stops, page, metrics, firstLine: firstLine, window: .init(start: window.0, end: window.1), rowEnd: rowEnd,
      scale: scale, foreground: 0xFF00_0000
    ) { out.append($0) }
    return out
  }

  func testABoxIsALittleLargerThanItsLettersAndOnWholePixels() throws {
    XCTAssertEqual([metrics.rowHeight, metrics.textTop, metrics.fontHeight], [20, 2, 16])
    for (scale, left, right) in [(CGFloat(2), 28.5, 59.5), (3, 86.0 / 3, 179.0 / 3)] {
      let box = try XCTUnwrap(boxes(Page("let abc"), [stop(2, 5)], scale: scale).first)
      XCTAssertEqual(box.rect.minX, left - 1, accuracy: 0.001)
      XCTAssertEqual(box.rect.maxX, right + 1, accuracy: 0.001)
      XCTAssertEqual([box.rect.minY, box.rect.maxY], [1, 19])
    }
  }

  func testAWrappedStopHasABoxOnEachRowAndNoneHangsOver() {
    let page = Page("0123456789abcdefghij", perRow: 8)
    let found = boxes(page, [stop(6, 18)], rowEnd: 8 + 80)
    XCTAssertEqual(found.map(\.rect.minY), [1, 21, 41])
    XCTAssertEqual(found.map { $0.rect.maxX <= 8 + 80 + 1 }, [true, true, true])
    XCTAssertEqual(found[1].rect.minX, 7, "from the start of the row")
    XCTAssertEqual(boxes(page, [stop(6, 8)]).count, 1, "one that ends with the row has none on the next")
  }

  func testAnEmptyStopIsALine2Wide() {
    let found = boxes(Page("f(, )\n"), [stop(2, 2), stop(5, 5, last: true)])
    XCTAssertEqual(found.map(\.rect.width), [2, 2])
    XCTAssertEqual(found.map(\.fill), [0x5900_0000, 0x5900_0000], "in the color of the line")
    XCTAssertEqual(found.map(\.line), [0, 0])
  }

  func testAStopOutsideOfTheWindowHasNoBox() {
    let page = Page("aaaa\nbbbb\ncccc", viewHeight: 40)
    let all = [stop(0, 2), stop(3, 3), stop(5, 7), stop(9, 9), stop(10, 12), stop(14, 14)]
    let shown = boxes(page, all, window: (5, 9), firstLine: 1)
    XCTAssertEqual(shown.map(\.rect.minY), [21, 21])
    XCTAssertEqual(boxes(page, all).count, 4, "the last line is below the view")
  }

  func testABoxInABoxLiesOverIt() {
    let found = boxes(Page("aaaaaaaaaa"), [stop(0, 6), stop(1, 4), stop(2, 2), stop(4, 6), stop(6, 8)])
    XCTAssertEqual(found.map(\.depth), [0, 1, 2, 1, 0])
  }
}

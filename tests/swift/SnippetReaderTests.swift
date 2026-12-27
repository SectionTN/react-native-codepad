import CodepadCore
import XCTest

/// What the core reads out of a suggestion's text, past what the shared vectors hold.
final class SnippetReaderTests: XCTestCase {
  private struct Stop: Equatable {
    let number: Int
    let start: Int
    let end: Int
  }

  private func read(_ source: String) -> (text: String, stops: [Stop]) {
    let units = Array(source.utf16)
    var length: UInt32 = 0
    let count = cp_test_snippet(units, UInt32(units.count), nil, 0, nil, 0, &length)
    // One more than needed, so an empty text has a buffer too.
    var ints = [Int32](repeating: 0, count: Int(count) + 1)
    var text = [UInt16](repeating: 0, count: Int(length) + 1)
    cp_test_snippet(units, UInt32(units.count), &ints, UInt32(ints.count), &text, UInt32(text.count), &length)
    var stops: [Stop] = []
    for at in stride(from: 0, to: Int(count), by: 3) {
      stops.append(Stop(number: Int(ints[at]), start: Int(ints[at + 1]), end: Int(ints[at + 2])))
    }
    return (String(decoding: text.prefix(Int(length)), as: UTF16.self), stops)
  }

  private func nested(_ depth: Int) -> String {
    (1...depth).map { "${\($0):" }.joined() + "x" + String(repeating: "}", count: depth)
  }

  func testSixteenStopsInsideEachOtherAreTheMost() {
    let most = read(nested(16))
    XCTAssertEqual(most.text, "x")
    XCTAssertEqual(most.stops, (1...16).map { Stop(number: $0, start: 0, end: 1) })
    let over = read(nested(17))
    XCTAssertEqual(over.text, "${17:x}")
    XCTAssertEqual(over.stops, (1...16).map { Stop(number: $0, start: 0, end: 6) })
  }

  func testFiveHundredStopsAreTheMost() {
    let read = read((1...501).map { "$\($0);" }.joined())
    XCTAssertEqual(read.stops.count, 500)
    XCTAssertEqual(read.stops.last, Stop(number: 500, start: 499, end: 499))
    XCTAssertEqual(read.text, String(repeating: ";", count: 500) + "$501;")
  }

  func testStopsThatDoubleATextStayPlain() {
    let doubling = "${1:ab}" + (2...60).map { "${\($0):$\($0 - 1)$\($0 - 1)}" }.joined()
    XCTAssertEqual(read(doubling).text, doubling)
    XCTAssertEqual(read(doubling).stops, [])
    // Nothing to double yet, but one letter in the first one would.
    let empty = "$1" + (2...60).map { "${\($0):$\($0 - 1)$\($0 - 1)}" }.joined()
    XCTAssertEqual(read(empty).text, empty)
    XCTAssertEqual(read(empty).stops, [])
  }

  func testCopiesThatAddMoreThanAMillionUnitsStayPlain() {
    func source(_ letters: Int) -> String {
      "${1:" + String(repeating: "a", count: letters) + "}" + String(repeating: "$1", count: 16)
    }
    XCTAssertEqual(read(source(65_536)).text.utf16.count, 17 * 65_536)
    XCTAssertEqual(read(source(65_537)).stops, [])
    XCTAssertEqual(read(source(65_537)).text, source(65_537))
  }

  func testLongBrokenTextsAreReadInOnePass() {
    for part in ["${1:", "${1|", "${1|a,", "${1", "$", "${a:", "\\", "}", "${1:$1", "${1|a|"] {
      let source = String(repeating: part, count: 40_000)
      let start = Date()
      _ = read(source)
      XCTAssertLessThan(Date().timeIntervalSince(start), 2, part)
    }
  }

  func testLoneSurrogatesPassThrough() {
    let units: [UInt16] = [0xD83D, 0x24, 0x31, 0xDE00]
    var length: UInt32 = 0
    var ints = [Int32](repeating: 0, count: 8)
    var text = [UInt16](repeating: 0, count: 8)
    let count = cp_test_snippet(units, UInt32(units.count), &ints, 8, &text, 8, &length)
    XCTAssertEqual(Array(ints.prefix(Int(count))), [1, 1, 1])
    XCTAssertEqual(Array(text.prefix(Int(length))), [0xD83D, 0xDE00])
  }
}

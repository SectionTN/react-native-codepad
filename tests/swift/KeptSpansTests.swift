import XCTest

@testable import Codepad

final class KeptSpansTests: XCTestCase {
  // What the tests type and no text has.
  private static let new = Set("#q".utf16)
  private static let dot = UInt16(46)
  private static let wrong = UInt16(63)

  /// An editor that shows its first lines, each letter with its own code as its style, and keeps what the last parse gave.
  private final class Shown {
    let core: EditorCore
    let kept = KeptSpans()
    private let lines: Int
    private var cache: [Int: [Int]] = [:]

    init(_ text: String, lines: Int = 1000) {
      core = EditorCore(text)
      self.lines = lines
      core.onChange = { [unowned self] change, _ in
        let doc = core.document
        let line = doc.lineAt(change.start)
        kept.edited(line, change.start - doc.lineStart(line), change) { cache[$0] }
        let last = line + change.removed.utf16.filter { $0 == 10 }.count
        let delta = change.inserted.utf16.filter { $0 == 10 }.count - (last - line)
        var moved: [Int: [Int]] = [:]
        for (at, spans) in cache where at < line || at > last { moved[at > last ? at + delta : at] = spans }
        cache = moved
      }
      parsed()
    }

    /// Every drawn line has the styles of its letters.
    func parsed() {
      cache = [:]
      kept.clear()
      for line in 0..<min(lines, core.document.lineCount) {
        cache[line] = core.document.line(line).enumerated().flatMap { [$0.offset, $0.offset + 1, Int($0.element)] }
      }
    }

    func text(_ count: Int) -> [String] { (0..<count).map { core.document.lineString($0) } }

    /// The letters of a line that are painted, a dot for one without a color and a question mark for another letter's.
    func painted(_ line: Int) -> String {
      let text = core.document.line(line)
      var out = [UInt16](repeating: KeptSpansTests.dot, count: text.count)
      let spans = cache[line] ?? kept[line] ?? []
      for i in stride(from: 0, to: spans.count, by: 3) {
        for at in spans[i]..<spans[i + 1] {
          // A new letter takes the color in front of it until the parse.
          let old = KeptSpansTests.new.contains(text[at]) ? KeptSpansTests.dot : KeptSpansTests.wrong
          out[at] = Int(text[at]) == spans[i + 2] ? text[at] : old
        }
      }
      return String(decoding: out, as: UTF16.self)
    }

    func painted() -> [String] { (0..<core.document.lineCount).map { painted($0) } }
  }

  private let linked = "let ${1:x} = 1;\nf($1, $1);\nreturn $1;"

  func testALetterInALinkedStopKeepsTheColorsOfEveryLineItIsOn() {
    let s = Shown("")
    s.core.accept(linked)
    s.parsed()
    s.core.typeText("q")
    XCTAssertEqual(s.text(3), ["let q = 1;", "f(q, q);", "return q;"])
    XCTAssertEqual(s.painted(), ["let . = 1;", "f(., .);", "return .;"])
  }

  func testEnterInALinkedStopKeepsTheColorsInFrontOfItAndBehindIt() {
    let s = Shown("")
    s.core.accept(linked)
    s.parsed()
    s.core.insertNewline()
    XCTAssertEqual(s.text(7), ["let ", " = 1;", "f(", ", ", ");", "return ", ";"])
    XCTAssertEqual(s.painted(), s.text(7))
  }

  func testATextOfSeveralLinesThatGoesKeepsWhatIsLeftOfItsFirstAndLast() {
    let s = Shown("first one\nsecond\nthird one\nlast")
    s.core.replace(6, 23, "#")
    XCTAssertEqual(s.text(2), ["first #one", "last"])
    XCTAssertEqual(s.painted(), ["first .one", "last"])
    s.core.replace(0, 0, "#\n#")
    XCTAssertEqual(s.painted(), [".", ".first .one", "last"])
  }

  func testAnyEditsPaintNoLetterInTheColorOfAnother() {
    var seed: UInt64 = 7
    func random(_ below: Int) -> Int {
      seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
      return Int(seed >> 33) % below
    }
    let letters = Array("abcdefghijklmnopqrstuvwxyz")
    let lines = (0..<30).map { "line \($0) of \(String(repeating: letters[$0 % 26], count: 5))" }
    let s = Shown(lines.joined(separator: "\n"))
    let marks = ["", "#", "##", "\n", "\n#", "#\n#\n"]
    for step in 0..<400 {
      let length = s.core.document.length
      let start = random(length + 1)
      let end = min(length, start + (random(4) == 0 ? random(40) : random(3)))
      let before = Array(s.painted().joined(separator: "\n").utf16)
      s.core.replace(start, end, marks[random(marks.count)])
      let after = Array(s.painted().joined(separator: "\n").utf16)
      XCTAssertFalse(after.contains(Self.wrong), "step \(step)")
      // What stood in front of the edit and behind it is painted as it was.
      XCTAssertEqual(before.prefix(start), after.prefix(start), "step \(step)")
      XCTAssertEqual(Array(before.suffix(length - end)), Array(after.suffix(length - end)), "step \(step)")
    }
  }

  func testManyEditsBeforeAFrameKeepNoMoreThanTheEditedLines() {
    let s = Shown((0..<KeptSpans.most + 100).map { "line \($0)" }.joined(separator: "\n"))
    for line in 0..<KeptSpans.most + 100 {
      let start = s.core.document.lineStart(line)
      s.core.replace(start, start, "#")
    }
    XCTAssertEqual(s.kept.size, KeptSpans.most)
    for _ in 0..<1000 { s.core.replace(0, 0, "\n") }
    XCTAssertEqual(s.kept.size, KeptSpans.most)
    let plain = Shown("a\nb", lines: 0)
    for _ in 0..<20 { plain.core.replace(0, 0, "x\n") }
    XCTAssertEqual(plain.kept.size, 0, "lines without colors keep nothing")
  }

  // Replacing thousands of matches in a minified file moved all the spans of its one line for each of them.
  func testALineWithThousandsOfEditsGivesItsColorsUp() {
    let s = Shown(String(repeating: "a,", count: 5_000) + "\nlast")
    for i in 0..<20 { s.core.replace(i * 3, i * 3, "#") }
    XCTAssertTrue(s.painted(0).hasSuffix("a,a,a,"), "a letter with its copies keeps them")
    for i in 20..<4_000 { s.core.replace(i * 2, i * 2, "#") }
    XCTAssertNil(s.kept[0])
    XCTAssertEqual(s.painted(1), "last")
    s.parsed()
    s.core.replace(0, 0, "#")
    XCTAssertNotNil(s.kept[0], "until the next parse")
  }

  func testALineThatLosesAllItsColorsIsForgotten() {
    let kept = KeptSpans()
    kept.keep(3, [0, 2, 5])
    XCTAssertEqual(kept[3], [0, 2, 5])
    kept.keep(3, [])
    XCTAssertNil(kept[3])
  }
}

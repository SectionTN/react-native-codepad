import CoreGraphics
import Foundation
import XCTest

@testable import Codepad

/// The rules for the stops of a snippet that every platform has in common, and what iOS adds to them.
@MainActor
final class SnippetTests: XCTestCase {
  private nonisolated static let none = SnippetState(
    active: false, hasPrevious: false, nextIsLast: false, range: TextRange(start: 0, end: 0), version: 0)

  private func rows(_ table: String) throws -> [[String: Any]] {
    let url = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("vectors/views/snippet.json")
    let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    let rows = try XCTUnwrap(root[table] as? [[String: Any]])
    XCTAssertFalse(rows.isEmpty)
    return rows
  }

  private func name(_ row: [String: Any]) -> String { row["name"] as? String ?? "" }

  func testKeys() throws {
    let keys: [String: Key] = ["Tab": .tab, "Escape": .escape, "Enter": .enter, "ArrowDown": .down]
    let held: [String: Modifiers] = ["shift": .shift, "ctrl": .control, "alt": .option, "meta": .command]
    let does: [String: SnippetKey] = ["next": .next, "previous": .previous, "end": .end]
    for row in try rows("keys") {
      let key = try XCTUnwrap(keys[row["key"] as? String ?? ""])
      var modifiers: Modifiers = []
      for with in row["with"] as? [String] ?? [] { modifiers.insert(try XCTUnwrap(held[with])) }
      let expected = try (row["does"] as? String).map { try XCTUnwrap(does[$0]) }
      let composing = row["composing"] as? Bool ?? false
      XCTAssertEqual(KeyCommands.snippetKey(key, modifiers, composing: composing), expected, name(row))
    }
  }

  func testChip() throws {
    let displays: [String: CompletionDisplay] = ["auto": .auto, "popup": .popup, "strip": .strip, "none": .app]
    let says: [String: SnippetChip] = ["next": .next, "done": .done]
    for row in try rows("chip") {
      let state = SnippetState(
        active: try XCTUnwrap(row["active"] as? Bool), hasPrevious: false, nextIsLast: row["last"] as? Bool ?? false,
        range: TextRange(start: 0, end: 0), version: 1)
      let chip = SnippetChip.of(
        state, display: try XCTUnwrap(displays[row["display"] as? String ?? ""]),
        docked: try XCTUnwrap(row["docked"] as? Bool), stripOpen: row["list"] as? String == "strip")
      XCTAssertEqual(chip, try (row["says"] as? String).map { try XCTUnwrap(says[$0]) }, name(row))
    }
  }

  func testLooks() throws {
    for row in try rows("looks") {
      let flags = try XCTUnwrap(row["flags"] as? [String])
      let stop = SnippetStop(
        range: TextRange(start: 4, end: flags.contains("empty") ? 4 : 5), current: flags.contains("current"),
        copy: flags.contains("copy"), last: flags.contains("last"))
      let fill: UInt32 = row["fill"] as? Bool == true ? 0x1710_2030 : 0
      let line: UInt32 = row["line"] as? Bool == true ? 0x5910_2030 : 0
      XCTAssertEqual(StopLook.fill(stop, 0xFF10_2030), fill, "\(name(row)): fill")
      XCTAssertEqual(StopLook.line(stop, 0xFF10_2030), line, "\(name(row)): line")
    }
    let current = SnippetStop(range: TextRange(start: 0, end: 1), current: true, copy: false, last: false)
    XCTAssertEqual(StopLook.line(current, 0x80FF_FFFF), 0x2DFF_FFFF, "a foreground that is half clear keeps its share")
  }

  func testAColorKeepsItsPartsAsANumber() {
    XCTAssertEqual(ThemeColors.argb(ThemeColors.color(0x1F, 0x23, 0x28)), 0xFF1F_2328)
    XCTAssertEqual(ThemeColors.argb(ThemeColors.parse(css: "#0969da33")!), 0x3309_69DA)
    XCTAssertEqual(ThemeColors.argb(CGColor(gray: 1, alpha: 0)), 0x00FF_FFFF, "a gray has one part")
  }

  /// A core that only says where the snippet is, and counts how often it is asked.
  private final class Source: SnippetSource {
    var asked = 0
    var now = SnippetTests.none
    var state: SnippetState {
      asked += 1
      return now
    }
    var stops: [SnippetStop] { [] }
  }

  @MainActor
  private final class Said {
    let source = Source()
    var listens = true
    var sent: [SnippetEvent?] = []
    private(set) var controller: SnippetController!

    init() {
      controller = SnippetController(
        source: { [source] in source },
        listener: { [unowned self] in listens ? { self.sent.append($0) } : nil })
    }

    func begin(_ state: SnippetState) {
      source.now = state
      controller.accepted()
    }
  }

  private func state(_ start: Int, _ end: Int, hasPrevious: Bool = false, last: Bool = false) -> SnippetState {
    SnippetState(
      active: true, hasPrevious: hasPrevious, nextIsLast: last, range: TextRange(start: start, end: end), version: 1)
  }

  func testEvents() throws {
    for row in try rows("events") {
      let s = Said()
      for (i, frame) in try XCTUnwrap(row["frames"] as? [[String: Any]]).enumerated() {
        var event: SnippetEvent?
        if let snippet = frame["snippet"] as? [String: Any] {
          let now = state(
            try XCTUnwrap(snippet["start"] as? Int), try XCTUnwrap(snippet["end"] as? Int),
            hasPrevious: try XCTUnwrap(snippet["hasPrevious"] as? Bool), last: try XCTUnwrap(snippet["last"] as? Bool))
          event = SnippetEvent(range: now.range, hasPrevious: now.hasPrevious, last: now.nextIsLast)
          s.begin(now)
        } else {
          s.source.now = Self.none
          s.controller.touch()
        }
        s.controller.report()
        XCTAssertEqual(s.sent, frame["sends"] as? Bool == true ? [event] : [], "\(name(row)), frame \(i)")
        s.sent = []
      }
    }
  }

  func testTheCoreIsAskedNothingUntilSomethingIsAcceptedAndNothingOnceItEnded() {
    let s = Said()
    func frames() {
      for _ in 0..<3 {
        s.controller.touch()
        XCTAssertFalse(s.controller.active)
        XCTAssertEqual(s.controller.stops, [])
        s.controller.report()
      }
    }
    frames()
    XCTAssertEqual(s.source.asked, 0)
    s.begin(state(0, 1))
    s.controller.touch()
    s.controller.touch()
    for _ in 0..<3 { XCTAssertTrue(s.controller.active) }
    XCTAssertEqual(s.source.asked, 2, "once for any number of changes")
    s.source.now = Self.none
    s.controller.touch()
    XCTAssertFalse(s.controller.active)
    frames()
    XCTAssertEqual(s.source.asked, 3)
  }

  func testAnAppThatListensLaterAndOneWhoseDocumentGoesHearIt() {
    let s = Said()
    s.listens = false
    s.begin(state(2, 3, last: true))
    s.controller.report()
    XCTAssertEqual(s.sent, [])
    s.listens = true
    s.controller.report()
    XCTAssertEqual(s.sent, [SnippetEvent(range: TextRange(start: 2, end: 3), hasPrevious: false, last: true)])
    s.controller.reset()
    s.controller.report()
    s.controller.report()
    XCTAssertEqual(s.sent.dropFirst(), [nil])
  }

  // JavaScript sends the last one itself when the editor is unmounted.
  func testAViewThatIsGoneSendsNothingMore() {
    let s = Said()
    s.begin(state(0, 1))
    s.controller.report()
    s.controller.close()
    s.controller.report()
    XCTAssertEqual(s.sent.count, 1)
  }

  func testTheStopsAreReadOnceForEachChange() {
    final class Counted: SnippetSource {
      let core: EditorCore
      var read = 0
      init(_ core: EditorCore) { self.core = core }
      var state: SnippetState { core.snippets.state }
      var stops: [SnippetStop] {
        read += 1
        return core.snippets.stops
      }
    }
    let s = SnippetHarness("f(${1:a}, $1, ${2:b})$0")
    let source = Counted(s.core)
    let controller = SnippetController(source: { source }, listener: { nil })
    controller.accepted()
    for _ in 0..<3 {
      XCTAssertEqual(controller.stops.map { [$0.range.start, $0.range.end] }, [[2, 3], [5, 6], [8, 9], [10, 10]])
      XCTAssertEqual(controller.stops.map(\.current), [true, false, false, false])
    }
    XCTAssertEqual(source.read, 1)
    s.select("a", 2)
    controller.touch()
    XCTAssertEqual(controller.stops.map(\.current), [false, true, false, false])
  }
}

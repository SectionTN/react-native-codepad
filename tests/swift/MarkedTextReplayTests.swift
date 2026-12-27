import Foundation
import XCTest

@testable import Codepad

/// Replays the keyboard sessions under tests/ime-ios against a fresh core and checks the state after every call.
final class MarkedTextReplayTests: XCTestCase {
  func testReplay() throws {
    let files = try FileManager.default.contentsOfDirectory(atPath: Recordings.dir.path).filter { $0.hasSuffix(".json") }.sorted()
    XCTAssertFalse(files.isEmpty, "no recordings under \(Recordings.dir.path)")
    for file in files {
      let sessions = try Recordings.sessions(file)
      for (i, session) in sessions.enumerated() { replay(session, label: "\(file) session \(i + 1)") }
    }
  }

  private func replay(_ session: [String: Any], label: String) {
    guard let initial = session["initial"] as? [String: Any], let text = initial["text"] as? String,
      let sel = initial["selection"] as? [Int], sel.count == 2
    else {
      XCTFail("\(label): bad initial state")
      return
    }
    let core = EditorCore(text)
    core.setSelection(anchor: sel[0], head: sel[1])
    let s = MarkedTextSession(core: core)
    let steps = session["steps"] as? [[String: Any]] ?? []
    for (i, step) in steps.enumerated() {
      let call = step["call"] as? String ?? ""
      let args = step["args"] as? [Any] ?? []
      let at = "\(label) step \(i + 1) (\(call))"
      XCTAssertTrue(Recordings.run(call, args, on: s), "\(at): unknown call")
      guard let after = step["after"] as? [String: Any] else { continue }
      if let v = after["sel"] as? [Int] { XCTAssertEqual(core.selection, Selection(anchor: v[0], head: v[1]), "\(at) selection") }
      if after.keys.contains("marked") {
        let expected = (after["marked"] as? [Int]).map { TextRange(start: $0[0], end: $0[1]) }
        XCTAssertEqual(s.marked, expected, "\(at) marked")
      }
      if let v = after["len"] as? Int { XCTAssertEqual(core.document.length, v, "\(at) length") }
      if let v = after["text"] as? String { XCTAssertEqual(core.document.text(), v, "\(at) text") }
    }
  }
}

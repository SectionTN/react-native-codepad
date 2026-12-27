import XCTest

@testable import Codepad

/// The suggestion list under the calls the iOS keyboards make.
@MainActor
final class CompletionReplayTests: XCTestCase {
  /// Steps through a recording. `after` runs behind every call, with the text as it is then.
  private func replay(
    _ file: String, text: String? = nil, _ config: CompletionConfig = CompletionConfig(enabled: true),
    after: (CompletionHarness, String) -> Void
  ) throws -> CompletionHarness {
    let session = try XCTUnwrap(Recordings.sessions(file).first)
    let initial = try XCTUnwrap((session["initial"] as? [String: Any])?["text"] as? String)
    let t = CompletionHarness(text ?? initial, config)
    if text != nil { t.core.setSelection(anchor: initial.utf16.count, head: initial.utf16.count) }
    for step in session["steps"] as? [[String: Any]] ?? [] {
      t.call(step["call"] as? String ?? "", step["args"] as? [Any] ?? [])
      after(t, t.core.document.text())
    }
    return t
  }

  func testATypedWordOpensTheListAtItsSecondLetter() throws {
    var seen: [String] = []
    _ = try replay("typed-word.json") { t, text in
      // UIKit selects the letter and deletes it in one turn, so no frame comes between.
      if !t.core.selection.isEmpty { return }
      guard let event = t.event() else { return seen.append("\(text): -") }
      seen.append("\(text): \(event.open ? event.labels.joined(separator: " ") : "closed")")
      XCTAssertEqual(event.selected, -1, "no row is highlighted for a keyboard on the screen")
    }
    XCTAssertEqual(
      seen,
      ["console c: -", "console co: console", "console con: console", "console co: console", "console co : closed"])
  }

  func testMarkedTextOpensNothing() throws {
    let config = CompletionConfig(enabled: true, provider: true, minLength: 1)
    for (file, text) in [("pinyin.json", "\nni nihao"), ("kana.json", "x = \nかな かなた")] {
      let t = try replay(file, text: text, config) { t, _ in
        t.pass(200)
        if t.session.marked == nil { return }
        XCTAssertNil(t.event(), file)
        XCTAssertEqual(t.asked, [], file)
      }
      XCTAssertNil(t.session.marked, "\(file) ends its marked text")
    }
  }

  // The word is finished, so nothing asks about it although its last letters are new.
  func testAnAutocorrectionOpensNothing() throws {
    let config = CompletionConfig(enabled: true, provider: true)
    let t = try replay("autocorrect-replace.json", text: "\nthen the", config) { t, _ in XCTAssertFalse(t.list.open) }
    XCTAssertNil(t.event())
    t.pass(200)
    XCTAssertEqual(t.asked, [])
  }
}

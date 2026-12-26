import XCTest

@testable import Codepad

/// The buffer a provider's answer crosses to the core in.
final class CompletionAnswerTests: XCTestCase {
  private let core = EditorCore()

  // Lengths of label, insert, detail, filter and sort, then kind, snippet, start, end and the count of extra edits.
  private func item(_ label: Int32, kind: Int32 = 0, extras: Int32 = 0) -> [Int32] {
    [label, -1, -1, -1, -1, kind, 0, -1, -1, extras]
  }

  func testAMalformedAnswerChangesNothing() {
    core.completions.configure(CompletionConfig(enabled: true, builtIn: false, provider: true))
    core.typeText("co")
    let before = core.completions.sync(nil, .typed)
    XCTAssertNotEqual(before.request, 0)
    let broken: [(name: String, items: [Int32])] = [
      ("a label past the text", item(8)),
      ("a second label past the text", item(7) + item(1)),
      ("a negative length", item(-2)),
      ("a negative count of extra edits", item(7, extras: -1)),
      ("more extra edits than there are", item(7, extras: 2) + [0, 0, 0]),
      ("a count of extra edits that overflows", item(7, extras: .max)),
      ("an extra edit past the text", item(7, extras: 1) + [0, 0, 1]),
      ("an item cut off", item(7).dropLast()),
      ("a second item cut off", item(7) + item(0).dropLast()),
    ]
    for (name, items) in broken {
      XCTAssertFalse(core.completions.answer(before.request, items: items, text: "console", incomplete: false), name)
      XCTAssertEqual(core.completions.sync(nil, []), before, name)
    }
    // A kind the core does not know is text, since the item itself is fine.
    XCTAssertTrue(core.completions.answer(before.request, items: item(7, kind: 99), text: "console", incomplete: false))
    XCTAssertEqual(core.completions.rows(0, 10).map(\.kind), [.text])
  }
}

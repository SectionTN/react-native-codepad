import CodepadCore
import XCTest

/// How a typed word matches a suggestion's label, and which letters the list marks.
final class CompletionMatchTests: XCTestCase {
  /// The core's ranks, best first.
  private enum Rank: Int32 {
    case exact, prefix, prefixAnyCase, wordStarts, letters, none
  }

  private func match(_ typed: String, _ label: String) -> (rank: Int32, offsets: [Int32]) {
    let word = Array(typed.utf16)
    let text = Array(label.utf16)
    var out = [Int32](repeating: 0, count: text.count)
    var count: UInt32 = 0
    let rank = cp_test_completion_match(
      word, UInt32(word.count), text, UInt32(text.count), &out, UInt32(out.count), &count
    )
    return (rank, Array(out.prefix(Int(count))))
  }

  func testRanksAndMatchedLetters() {
    let rows: [(typed: String, label: String, rank: Rank, offsets: [Int32])] = [
      ("return", "return", .exact, [0, 1, 2, 3, 4, 5]),
      ("re", "return", .prefix, [0, 1]),
      ("ma", "MAX_RETRIES", .prefixAnyCase, [0, 1]),
      ("mr", "MAX_RETRIES", .wordStarts, [0, 4]),
      ("gebo", "getElementBounds", .wordStarts, [0, 1, 10, 11]),
      // Taking "ge" first leaves the l at no word start.
      ("gel", "getElement", .wordStarts, [0, 3, 4]),
      ("xh", "XMLHttp", .wordStarts, [0, 3]),
      // Only the last capital of a run starts a word.
      ("ml", "XMLHttp", .none, []),
      ("v2", "parseV2", .wordStarts, [5, 6]),
      // A digit after a letter starts a word, and so does a capital after a digit when a lowercase letter follows.
      ("b6e", "base64Encode", .wordStarts, [0, 4, 6]),
      ("cnl", "console", .letters, [0, 2, 5]),
      // The l inside "value" starts no word, the one of "listen" does.
      ("lin", "value_listen", .letters, [6, 7, 11]),
      // Two letters in order are noise.
      ("cl", "console", .none, []),
      // The first letter starts no word.
      ("ole", "console", .none, []),
      ("ét", "été", .prefix, [0, 1]),
      ("ÉT", "été", .prefixAnyCase, [0, 1]),
      // An accented letter is part of the word, so the t after it starts none.
      ("ta", "étage", .none, []),
      ("ос", "ОСТАТОК", .prefixAnyCase, [0, 1]),
      // Capitals of other scripts start words too.
      ("дп", "датаПлатежа", .wordStarts, [0, 4]),
      // The final sigma folds to another letter and is no capital.
      ("λσ", "λόγος", .none, []),
      // The accent is a unit of its own here, and the T after it still starts no word.
      ("ta", "E\u{301}TAT", .none, []),
      // An accent is no lowercase letter either, so the E before it is not the last capital of the run.
      ("et", "XE\u{301}TAT", .none, []),
      ("", "anything", .prefix, []),
      ("returns", "return", .none, []),
      // A label past 256 units matches by its start only.
      ("ge", "get" + String(repeating: "a", count: 300), .prefix, [0, 1]),
      ("ba", "b_" + String(repeating: "a", count: 254), .wordStarts, [0, 2]),
      ("ba", "b_" + String(repeating: "a", count: 255), .none, []),
    ]
    for row in rows {
      let found = match(row.typed, row.label)
      XCTAssertEqual(found.rank, row.rank.rawValue, "\(row.typed) in \(row.label)")
      XCTAssertEqual(found.offsets, row.offsets, "\(row.typed) in \(row.label)")
    }
  }
}

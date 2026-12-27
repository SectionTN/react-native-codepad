import Foundation
import XCTest

@testable import Codepad

/// The keyboard sessions under tests/ime-ios and the call of the session each of their steps stands for.
enum Recordings {
  static let dir = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("ime-ios")

  static func sessions(_ file: String) throws -> [[String: Any]] {
    let data = try Data(contentsOf: dir.appendingPathComponent(file))
    let root = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    return try XCTUnwrap(root["sessions"] as? [[String: Any]])
  }

  /// False for a call it does not know.
  static func run(_ call: String, _ args: [Any], on s: MarkedTextSession) -> Bool {
    switch call {
    case "insertText":
      s.insertText(args.first as? String ?? "")
    case "setMarkedText":
      let r = args.count > 1 ? args[1] as? [Int] ?? [0, 0] : [0, 0]
      s.setMarkedText(args.first as? String ?? "", selectedRange: NSRange(location: r[0], length: r[1]))
    case "unmarkText":
      s.unmarkText()
    case "deleteBackward":
      s.deleteBackward()
    case "replace":
      let r = args.first as? [Int] ?? [0, 0]
      s.replace(TextRange(start: r[0], end: r[1]), with: args.count > 1 ? args[1] as? String ?? "" : "")
    case "setSelection":
      let r = args.first as? [Int] ?? [0, 0]
      s.setSelection(Selection(anchor: r[0], head: r[1]))
    default:
      return false
    }
    return true
  }
}

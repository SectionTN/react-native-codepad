import CodepadCore
import Foundation
import XCTest

@testable import Codepad

/// nvim-treesitter's indent fixtures in tests/indent: every line of each whole file must compute the indent it has.
final class IndentFixtureTests: XCTestCase {
  private struct Spec: Decodable {
    struct Whole: Decodable {
      let file: String
      let xfail: Bool
    }
    let grammar: String
    let tabSize: Int32
    let insertSpaces: Bool
    let wholeFile: [Whole]
  }

  private static let dir = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("indent")

  // Every host language, so injected languages resolve.
  nonisolated(unsafe) private static let languages: [String: OpaquePointer] = {
    var out: [String: OpaquePointer] = [:]
    for (id, grammar) in HostLanguages.packages() { out[grammar] = HostLanguages.loadCore(id, grammar) }
    return out
  }()

  private func columns(_ line: Substring, _ tab: Int32) -> Int32 {
    var n: Int32 = 0
    for c in line {
      if c == " " { n += 1 } else if c == "\t" { n += tab - n % tab } else { break }
    }
    return n
  }

  /// The computed indent of every line that is not blank.
  private func computed(_ text: String, _ spec: Spec) -> [(line: Int, indent: Int32, own: Int32)] {
    let host = TestHost(threaded: false)
    for (grammar, language) in Self.languages { host.register(grammar, language) }
    var h = host.host()
    let engine = cp_engine_new(&h, 0, TestHost.onSnapshot)!
    cp_engine_set_language(engine, Self.languages[spec.grammar]!)
    let units = Array(text.utf16)
    var eh = cp_editor_host()
    let editor = cp_editor_new(&eh, units, UInt32(units.count))!
    var settings = cp_settings(tab_size: spec.tabSize, insert_spaces: spec.insertSpaces ? 1 : 0, auto_indent: 1, auto_close: 1)
    cp_editor_set_settings(editor, &settings)
    cp_editor_attach(editor, engine)
    host.drain()
    host.pump()
    var out: [(line: Int, indent: Int32, own: Int32)] = []
    for (index, line) in text.split(separator: "\n", omittingEmptySubsequences: false).enumerated() {
      if line.allSatisfy({ $0 == " " || $0 == "\t" }) { continue }
      out.append((index + 1, cp_test_indent_line(editor, Int32(index), 0), columns(line, spec.tabSize)))
    }
    for s in host.takeSnapshots() { cp_engine_release(engine, s) }
    cp_editor_free(editor)
    cp_engine_close(engine)
    host.drain()
    host.pump()
    return out
  }

  private func eachWholeFile(_ body: (String, String, Spec, Spec.Whole) -> Void) throws {
    let specs = try FileManager.default.contentsOfDirectory(atPath: Self.dir.path).filter { $0.hasSuffix(".json") }.sorted()
    XCTAssertFalse(specs.isEmpty)
    for name in specs {
      let spec = try JSONDecoder().decode(Spec.self, from: Data(contentsOf: Self.dir.appendingPathComponent(name)))
      let folder = Self.dir.appendingPathComponent(String(name.dropLast(5)))
      for whole in spec.wholeFile {
        body("\(name) \(whole.file)", try String(contentsOf: folder.appendingPathComponent(whole.file), encoding: .utf8), spec, whole)
      }
    }
  }

  func testWholeFiles() throws {
    try eachWholeFile { name, text, spec, whole in
      // -1 keeps the line, so it passes in nvim too.
      let wrong = computed(text, spec).filter { $0.indent != $0.own && $0.indent != -1 }
      if whole.xfail {
        XCTAssertFalse(wrong.isEmpty, "\(name) passes, though nvim expects it to fail")
      } else {
        XCTAssertTrue(wrong.isEmpty, "\(name): \(wrong)")
      }
    }
  }

  // Every list over four children leaves its far ones out, where an app needs one over 256.
  func testFarSiblingsDoNotChangeTheAnswer() throws {
    defer { cp_test_set_long_list(0) }
    try eachWholeFile { name, text, spec, _ in
      cp_test_set_long_list(0)
      let whole = computed(text, spec)
      cp_test_set_long_list(4)
      let near = computed(text, spec)
      let changed = zip(whole, near).filter { $0.indent != $1.indent }.map { "\($0.line): \($1.indent), whole \($0.indent)" }
      XCTAssertTrue(changed.isEmpty, "\(name): \(changed.joined(separator: "; "))")
    }
  }
}

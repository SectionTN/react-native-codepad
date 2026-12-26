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
    struct Line: Decodable {
      let file: String
      let line: Int
      let text: String
      /// Columns, or the whitespace itself.
      let indent: Indent
      let xfail: Bool
    }
    enum Indent: Decodable {
      case columns(Int32)
      case text(String)
      init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer()
        self = try (try? .columns(value.decode(Int32.self))) ?? .text(value.decode(String.self))
      }
    }
    let grammar: String
    let tabSize: Int32
    let insertSpaces: Bool
    let wholeFile: [Whole]
    let newLine: [Line]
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
      if whole.xfail && name != Self.kept {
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

  /// Neovim moves the lines of a macro to column 0, which the editor leaves alone.
  private static let kept = "c.json preproc_func.c"

  /// Where the editor differs from Neovim on purpose, by file, line and typed text.
  private static let divergences: [String: String] = [
    "c/if_else.c:6 else": "a word moves its line once something ends it, so elsewhere never does",
    "c/if_else.c:13 else": "same",
    "c/if_else.c:20 else": "same",
    "c/label.c:3 normal:": "a goto label starts with a name, which no trigger set can hold",
    "java/javadoc.java:2 * Sample javadoc line": "Vim's comment leader adds the space",
    "rust/string.rs:2 brave new": "a line inside a string keeps the indent it is given",
    "javascript/ecma/ternary.js:3 //": "the next line goes under a ? that starts its line",
    "rust/comment.rs:3 a": "Vim's comment leader opens the line with ///",
    "rust/comment.rs:10 a": "same",
    "python/if_else.py:5 else:": "the if above has an else already",
    "python/if_else.py:5 elif False:": "same",
  ]

  /// Enter at the end of a line, then the text typed on the new one, through the editor's own keys.
  func testNewLines() throws {
    cp_test_set_indent_cap(0)
    defer { cp_test_set_indent_cap(Int64.min) }
    let specs = try FileManager.default.contentsOfDirectory(atPath: Self.dir.path).filter { $0.hasSuffix(".json") }.sorted()
    var wrong: [String] = []
    for name in specs {
      let spec = try JSONDecoder().decode(Spec.self, from: Data(contentsOf: Self.dir.appendingPathComponent(name)))
      let folder = Self.dir.appendingPathComponent(String(name.dropLast(5)))
      for c in spec.newLine where !c.xfail {
        let core = EditorCore(try String(contentsOf: folder.appendingPathComponent(c.file), encoding: .utf8))
        core.settings = EditorSettings(
          tabSize: Int(spec.tabSize), insertSpaces: spec.insertSpaces, autoIndent: true, autoCloseBrackets: false)
        let engine = TestEngine(core, spec.grammar)
        engine.settle()
        let end = core.document.lineStart(c.line - 1) + core.document.lineString(c.line - 1).utf16.count
        core.setSelection(anchor: end, head: end)
        core.insertNewline()
        core.typeText(c.text)
        let line = core.document.lineString(c.line)
        engine.close()
        // Neovim's runner compares how many characters the indent has, so a tab counts one.
        let got = line.prefix { $0 == " " || $0 == "\t" }.count
        let want: Int
        switch c.indent {
        case .columns(let n): want = Int(n)
        case .text(let s): want = s.count
        }
        let id = "\(name.dropLast(5))/\(c.file):\(c.line) \(c.text)"
        if got != want { wrong.append(id) }
      }
    }
    XCTAssertEqual(Set(wrong), Set(Self.divergences.keys))
  }
}

import CodepadCore
import Foundation
import XCTest

@testable import Codepad

/// Languages, styles and predicates of the C++ core, driven through its C API.
final class CoreLanguageTests: XCTestCase {
  private func load(
    _ id: String, _ pointer: UnsafeRawPointer?, _ highlights: String, _ injections: String = "",
    indents: String? = nil
  ) -> (OpaquePointer?, String) {
    var error = [CChar](repeating: 0, count: 512)
    var queries: [(kind: Int, text: String)] = [(CP_QUERY_HIGHLIGHTS, highlights), (CP_QUERY_INJECTIONS, injections)]
    if let indents { queries.append((CP_QUERY_INDENTS, indents)) }
    let language = withQueries(queries) { list, count in cp_language_load(id, pointer, list, count, &error, 512) }
    return (language, text(error))
  }

  private func javascript() throws -> OpaquePointer {
    try XCTUnwrap(HostGrammars.language(named: "javascript"))
  }

  /// How many matches of query over source pass their predicates, with the javascript grammar.
  private func accepted(_ query: String, _ source: String) throws -> Int32 {
    let (language, error) = load("javascript", UnsafeRawPointer(try javascript()), "(comment) @comment")
    let lang = try XCTUnwrap(language, error)
    var message = [CChar](repeating: 0, count: 512)
    let q = Array(query.utf8)
    let s = Array(source.utf16)
    let count = q.withUnsafeBufferPointer { qb in
      qb.withMemoryRebound(to: CChar.self) { qc in
        cp_test_predicate(lang, qc.baseAddress, UInt32(qc.count), s, UInt32(s.count), &message, 512)
      }
    }
    XCTAssertGreaterThanOrEqual(count, 0, text(message))
    return count
  }

  func testEveryHostLanguageLoads() throws {
    let packages = HostLanguages.packages()
    XCTAssertTrue(packages.contains { $0.grammar == "kv_lite" })
    for (id, grammar) in packages {
      let pointer = try XCTUnwrap(HostGrammars.language(named: grammar))
      var message = [CChar](repeating: 0, count: 512)
      let language = withQueries(HostLanguages.queries(id, grammar)) { list, count in
        cp_language_load(grammar, UnsafeRawPointer(pointer), list, count, &message, 512)
      }
      let error = text(message)
      XCTAssertNotNil(language, "\(grammar): \(error)")
      XCTAssertEqual(error, "", grammar)
      guard let language else { continue }
      XCTAssertEqual(String(cString: cp_language_id(language)), grammar)
      let compiled = cp_test_compile_indents(language, &message, 512)
      XCTAssertEqual(text(message), "", grammar)
      XCTAssertEqual(compiled, HostLanguages.queries(id, grammar).contains { $0.kind == CP_QUERY_INDENTS } ? 1 : 0, grammar)
    }
  }

  func testAbiOutsideRangeIsRefused() {
    // A TSLanguage starts with its ABI version; nothing else may be read once the check fails.
    let fake = UnsafeMutableRawPointer.allocate(byteCount: 4096, alignment: 16)
    defer { fake.deallocate() }
    fake.initializeMemory(as: UInt8.self, repeating: 0, count: 4096)
    fake.storeBytes(of: UInt32(cp_abi_max() + 1), as: UInt32.self)
    let (language, error) = load("future", UnsafeRawPointer(fake), "(comment) @comment")
    XCTAssertNil(language)
    XCTAssertTrue(error.contains("future"), error)
    XCTAssertTrue(error.contains("ABI"), error)
  }

  func testBadQueryNamesTheLanguage() throws {
    let (language, error) = load("javascript", UnsafeRawPointer(try javascript()), "((identifier) @x (#match? @x \"(\"))")
    XCTAssertNil(language)
    XCTAssertTrue(error.contains("javascript"), error)
    XCTAssertTrue(error.contains("match?"), error)
  }

  func testBrokenIndentsQueryKeepsTheLanguage() throws {
    let pointer = try XCTUnwrap(HostGrammars.language(named: "python"))
    let (language, error) = load(
      "python", UnsafeRawPointer(pointer), "(comment) @comment", indents: "(no_such_node) @indent.begin")
    XCTAssertEqual(error, "", "the load only keeps the query")
    var message = [CChar](repeating: 0, count: 512)
    XCTAssertEqual(cp_test_compile_indents(try XCTUnwrap(language), &message, 512), 0)
    XCTAssertTrue(text(message).hasPrefix("python indents"), text(message))
  }

  func testUnknownQueryKindsAreIgnored() throws {
    let pointer = try XCTUnwrap(HostGrammars.language(named: "python"))
    var error = [CChar](repeating: 0, count: 512)
    let queries: [(kind: Int, text: String)] = [(CP_QUERY_HIGHLIGHTS, "(comment) @comment"), (99, "((("), (-1, "(((")]
    let language = withQueries(queries) { list, count in
      cp_language_load("python", UnsafeRawPointer(pointer), list, count, &error, 512)
    }
    XCTAssertNotNil(language)
    XCTAssertEqual(text(error), "")
  }

  func testUnknownPredicatePassesLikeTheNativeEngines() throws {
    XCTAssertEqual(try accepted("((identifier) @x (#lua-match? @x \"^a\"))", "a; b;"), 2)
  }

  func testKindEqMatchesNodeTypes() throws {
    XCTAssertEqual(try accepted("((identifier) @x (#kind-eq? @x \"identifier\"))", "let a = b;"), 2)
    XCTAssertEqual(try accepted("((identifier) @x (#not-kind-eq? @x \"identifier\"))", "let a = b;"), 0)
    XCTAssertEqual(try accepted("((identifier) @x (#not-kind-eq? @x \"number\"))", "let a = b;"), 2)
  }

  func testStyleIdsRoundTrip() {
    let id = cp_style_id("keyword.function")
    XCTAssertEqual(cp_style_id("keyword.function"), id)
    var name = [CChar](repeating: 0, count: 64)
    XCTAssertEqual(cp_style_name(id, &name, 64), UInt32("keyword.function".utf8.count))
    XCTAssertEqual(text(name), "keyword.function")
    var short = [CChar](repeating: 0, count: 4)
    XCTAssertEqual(cp_style_name(id, &short, 4), UInt32("keyword.function".utf8.count))
  }

  func testEqAgainstAStringAndAnotherCapture() throws {
    XCTAssertEqual(try accepted("((identifier) @x (#eq? @x \"foo\"))", "foo; bar; foo;"), 2)
    XCTAssertEqual(try accepted("((identifier) @x (#not-eq? @x \"foo\"))", "foo; bar; foo;"), 1)
    let pair = "((assignment_expression left: (identifier) @a right: (identifier) @b) (#eq? @a @b))"
    XCTAssertEqual(try accepted(pair, "a = a; a = b;"), 1)
  }

  func testMatchIsAnUnanchoredSearch() throws {
    XCTAssertEqual(try accepted("((identifier) @x (#match? @x \"^[A-Z][A-Z_0-9]*$\"))", "FOO; Bar; BAZ_1;"), 2)
    XCTAssertEqual(try accepted("((identifier) @x (#match? @x \"ar\"))", "FOO; Bar; BAZ_1;"), 1)
    XCTAssertEqual(try accepted("((identifier) @x (#not-match? @x \"^[A-Z]\"))", "FOO; bar;"), 1)
  }

  func testAnyOfAndContains() throws {
    XCTAssertEqual(try accepted("((identifier) @x (#any-of? @x \"foo\" \"bar\"))", "foo; bar; baz;"), 2)
    XCTAssertEqual(try accepted("((identifier) @x (#contains? @x \"oo\" \"zz\"))", "foo; bar; boot;"), 2)
  }

  func testAnyFormsTestOneNodeInsteadOfAll() throws {
    // One capture name on both numbers: one match per two-number array, carrying two nodes.
    let pair = "(array . (number) @n . (number) @n .)"
    XCTAssertEqual(try accepted("(\(pair) (#match? @n \"^7$\"))", "[7, 7]; [1, 7]; [1, 2];"), 1)
    XCTAssertEqual(try accepted("(\(pair) (#any-match? @n \"^7$\"))", "[7, 7]; [1, 7]; [1, 2];"), 2)
  }

  func testParentAndAncestor() throws {
    XCTAssertEqual(try accepted("((identifier) @x (#has-parent? @x variable_declarator))", "let a = b; c;"), 2)
    XCTAssertEqual(try accepted("((identifier) @x (#not-has-parent? @x variable_declarator))", "let a = b; c;"), 1)
    XCTAssertEqual(try accepted("((identifier) @x (#has-ancestor? @x lexical_declaration))", "let a = b; c;"), 2)
  }

  func testMatchCountsCodePointsNotUnits() throws {
    XCTAssertEqual(try accepted("((string_fragment) @s (#match? @s \"^.{3}$\"))", "\"😀ab\";"), 1)
    XCTAssertEqual(try accepted("((string_fragment) @s (#match? @s \"^.{4}$\"))", "\"😀ab\";"), 0)
    XCTAssertEqual(try accepted("((string_fragment) @s (#match? @s \"^.{5}$\"))", "\"مرحبا\";"), 1)
  }

  func testDotStopsAtACarriageReturnLikeIcu() throws {
    XCTAssertEqual(try accepted("((template_string) @t (#match? @t \"^.a.b.$\"))", "`a\rb`;"), 0)
    XCTAssertEqual(try accepted("((template_string) @t (#match? @t \"^.a.b.$\"))", "`a-b`;"), 1)
  }
}

/// The text of a NUL-terminated C buffer.
private func text(_ buffer: [CChar]) -> String {
  String(decoding: buffer.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self)
}

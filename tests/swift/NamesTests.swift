import XCTest

@testable import Codepad

/// The table of names the worker keeps while the text changes under it.
final class NamesTests: XCTestCase {
  // The same edits on every run, so a failure can be read again.
  private struct Seeded: RandomNumberGenerator {
    var state: UInt64
    mutating func next() -> UInt64 {
      state ^= state << 13
      state ^= state >> 7
      state ^= state << 17
      return state
    }
  }

  private func suggesting(_ text: String, _ grammar: String) -> (EditorCore, TestEngine) {
    let core = EditorCore(text)
    core.completions.configure(CompletionConfig(enabled: true))
    let engine = TestEngine(core, grammar)
    _ = core.completions.sync(nil, [])
    return (core, engine)
  }

  private func fresh(_ text: String, _ grammar: String) -> [String] {
    let (_, engine) = suggesting(text, grammar)
    defer { engine.close() }
    return engine.names()
  }

  private static let texts: [(grammar: String, text: String, pieces: [String])] = [
    (
      "javascript", "const alpha = beta(gamma);\nfunction delta(alpha) {\n  return alpha.gamma + `x ${beta} y`;\n}\n",
      [
        "alpha", "be", "ta", " ", ".", "\n", "(", ")", "{", "}", "'", "`", "/*", "*/", "//", "${", "gamma = 1;\n",
        "é", "$x9",
      ]
    ),
    (
      "html",
      "<my-card title=\"beta\">alpha</my-card>\n<script>\nlet alpha = gamma;\n</script>\n"
        + "<style>\n.beta { color: red }\n</style>\n",
      [
        "alpha", "<", ">", "/", "</script>", "<script>", "<style>", "</style>", " ", "\n", "my-", "\"", "=", "<!--",
        "-->", "beta-gamma", "{", "}",
      ]
    ),
    (
      "markdown",
      "# alpha\n\n```js\nlet alpha = beta;\n```\n\ngamma `beta` text\n\n```python\ndef delta(alpha): pass\n```\n",
      [
        "```js\n", "```\n", "```python\n", "`", "alpha", "beta = 2\n", " ", "\n", "\n\n", "- ", "> ", "js", "<b>",
        "gamma",
      ]
    ),
    // Half of the edits leave code no parser can read, which is where a walk of a part of the tree goes wrong first.
    (
      "swift", "let alpha = beta.async(gamma)\n// delta\n",
      ["async", ".", "(", ")", "\n", " ", "\"", "\\(", "alpha", "`de`", "/*", "*/", "func ", "{", "}"]
    ),
  ]

  // A name lost, kept too long or counted twice by the walk of only what changed.
  func testRandomEditsMatchAFreshWalk() {
    for (grammar, text, pieces) in Self.texts {
      var random = Seeded(state: 0x9E37_79B9_7F4A_7C15)
      let (core, engine) = suggesting(text, grammar)
      defer { engine.close() }
      XCTAssertEqual(engine.names(), fresh(text, grammar), grammar)
      for step in 0..<400 {
        for _ in 0..<Int.random(in: 1...3, using: &random) {
          let length = core.document.length
          let start = Int.random(in: 0...length, using: &random)
          let removed = Bool.random(using: &random) ? 0 : Int.random(in: 0...min(12, length - start), using: &random)
          // A file that keeps growing takes long to parse and changes in fewer kinds of places.
          let end = length > 600 ? min(length, start + 60) : start + removed
          core.replace(start, end, pieces.randomElement(using: &random)!)
        }
        let got = engine.names()
        let expected = fresh(core.document.text(), grammar)
        guard got == expected else {
          let text = core.document.text().debugDescription
          return XCTFail("\(grammar) step \(step): \(got) is not \(expected) in \(text)")
        }
      }
    }
  }

  private static func long(_ lines: Int) -> String {
    (0..<lines).map { "const value\($0) = other\($0 % 97);\n" }.joined()
  }

  // The walk reads a long text in turns, and what it has not reached moves with every edit made in between.
  func testAnEditDuringTheFirstWalkLosesNothing() {
    let (core, engine) = suggesting(Self.long(4_000), "javascript")
    defer { engine.close() }
    engine.settle()
    for i in 0..<20 {
      core.replace(i * 5_000, i * 5_000 + i % 3, i % 2 == 0 ? "\nearly\(i);\n" : ";")
      if i % 4 == 0 { engine.settle() }
    }
    XCTAssertEqual(engine.names(), fresh(core.document.text(), "javascript"))
  }

  // A language that loads in mid walk asks for its fences, and with none in the text no pass comes to walk on.
  func testTheWalkGoesOnAfterAnotherLanguageLoads() {
    let (core, engine) = suggesting(Self.long(4_000), "javascript")
    defer { engine.close() }
    engine.settle()
    engine.whileHeld { engine.refreshInjections() }
    XCTAssertEqual(engine.names(), fresh(core.document.text(), "javascript"))
  }

  // Rows that come, go or move under the finger while nothing is typed.
  func testAnOpenListStaysAsItIsWhenTheWalkGoesOn() {
    let (core, engine) = suggesting("zebra1; zebra2;\n" + Self.long(4_000) + "zebra3;\n", "javascript")
    defer { engine.close() }
    core.setSelection(anchor: 16, head: 16)
    var opened: CompletionState?
    core.typeText("ze")
    engine.settle()
    engine.whileHeld { opened = core.completions.sync(engine.latest, .typed) }
    XCTAssertEqual(opened?.open, true)
    _ = engine.names()
    let after = core.completions.sync(engine.latest, [])
    XCTAssertEqual(after, opened)
    core.typeText("b")
    let typed = core.completions.sync(engine.latest, .typed)
    XCTAssertEqual(Set(core.completions.rows(0, typed.count).map(\.label)), ["zebra1", "zebra2", "zebra3"])
  }

  // Only the nearest names go in the list, so one that is left out has to come in as soon as a letter singles it out.
  func testANameLeftOutOfALongListComesWithTheNextLetter() {
    let far = "walnut;\n" + String(repeating: ";\n", count: 100_000)
    let near = (0..<150).map { "wall\($0); " }.joined()
    let (core, engine) = suggesting(far + near + "\n", "javascript")
    defer { engine.close() }
    core.setSelection(anchor: core.document.length, head: core.document.length)
    core.typeText("wal")
    _ = engine.names()
    let first = core.completions.sync(engine.latest, .typed)
    XCTAssertEqual(first.count, 100)
    XCTAssertEqual(core.completions.rows(0, 2).map(\.label), ["wall149", "wall148"])
    core.typeText("n")
    let next = core.completions.sync(engine.latest, .typed)
    XCTAssertEqual(core.completions.rows(0, next.count).map(\.label), ["walnut"])
  }

  // Names that are gone from the text stay in the table for a while, and looking at them must not use up the search.
  func testNamesWithNoUseLeftDoNotHideTheOthers() {
    let gone = (0..<700).map { "wx\($0)an;" }.joined()
    let far = String(repeating: ";\n", count: 100_000) + "wide_lane;"
    let (core, engine) = suggesting("\n" + gone + far, "javascript")
    defer { engine.close() }
    XCTAssertEqual(engine.names().count, 701)
    core.replace(1, 1 + gone.utf16.count, "")
    XCTAssertEqual(engine.names(), ["wide_lane\t1"])
    core.setSelection(anchor: 0, head: 0)
    core.typeText("wan")
    engine.settle()
    let state = core.completions.sync(engine.latest, .typed)
    XCTAssertEqual(core.completions.rows(0, state.count).filter { $0.source == .name }.map(\.label), ["wide_lane"])
  }

  // A package made before there were word lists would offer nothing at all.
  func testALanguageWithNoWordListTellsNamesByTheirNodes() {
    LanguageRegistry.register(
      HostProvider(
        id: "javascript_unlisted", pointer: HostGrammars.language(named: "javascript")!, highlights: "", injections: "",
        indents: "", indentTriggers: "", completions: ""))
    let (_, engine) = suggesting("alpha.beta = 'gamma'; // delta", "javascript_unlisted")
    defer { engine.close() }
    XCTAssertEqual(engine.names(), ["alpha\t1", "beta\t1"])
  }

  // The table is behind the text while the worker has edits to read, and its offsets are those of the older text.
  func testAnOpenListMeasuresFromTheWordWhileTheWorkerIsBehind() {
    let gap = String(repeating: "\n", count: 400)
    let (core, engine) = suggesting("wallet;\(gap)\nwan\n\(gap)\(gap)wagon;", "javascript")
    defer { engine.close() }
    XCTAssertEqual(engine.names(), ["wallet\t1", "wan\t1", "wagon\t1"])
    core.setSelection(anchor: 411, head: 411)
    XCTAssertTrue(core.completions.show(engine.latest, []).open)
    var shorter: CompletionState?
    engine.whileHeld {
      core.replace(0, 0, String(repeating: ";\n", count: 5_000))
      core.backspace()
      shorter = core.completions.sync(engine.latest, [])
    }
    let names = core.completions.rows(0, shorter!.count).filter { $0.source == .name }
    XCTAssertEqual(names.map(\.label), ["wallet", "wagon"])
  }

  // The worker writes the table while the main thread reads it, and a language change or close comes in mid walk.
  func testReadingTheNamesWhileTheWorkerWritesThem() {
    for round in 0..<4 {
      let (core, engine) = suggesting("\n" + Self.long(2_000), "javascript")
      engine.settle()
      var most = 0
      func open() {
        // The caret stands in no word, so the list reads names of the whole text each time.
        most = max(most, core.completions.show(engine.latest, []).count)
        core.completions.hide()
        engine.deliverNow()
      }
      for _ in 0..<200 { open() }
      for i in 0..<100 {
        core.replace(5_000 + i * 300, 5_000 + i * 300 + i % 9, i % 2 == 0 ? "\nwander\(i);\n" : "")
        for _ in 0..<5 { open() }
      }
      XCTAssertGreaterThan(most, 100)
      if round % 2 == 0 {
        engine.setLanguage("python")
        for _ in 0..<50 { open() }
        XCTAssertEqual(engine.names(), fresh(core.document.text(), "python"))
      }
      engine.close()
    }
  }

  // The walk takes many turns to replace them, and all that time they would be offered in the other language.
  func testNamesOfTheLanguageBeforeAreGoneAtOnce() {
    let (_, engine) = suggesting(Self.long(4_000), "javascript")
    defer { engine.close() }
    XCTAssertGreaterThan(engine.names().count, 4_000)
    engine.setLanguage("json")
    engine.settle()
    XCTAssertEqual(engine.namesSoFar(), [])
  }

  // An editor without suggestions pays for no table.
  func testNoNamesAreReadWithoutSuggestions() {
    let core = EditorCore("alpha; beta;")
    let engine = TestEngine(core, "javascript")
    defer { engine.close() }
    XCTAssertEqual(engine.names(), [])
    core.completions.configure(CompletionConfig(enabled: true, builtIn: false, provider: true))
    _ = core.completions.sync(engine.latest, [])
    XCTAssertEqual(engine.names(), [])
    core.completions.configure(CompletionConfig(enabled: true))
    _ = core.completions.sync(engine.latest, [])
    XCTAssertEqual(engine.names(), ["alpha\t1", "beta\t1"])
  }
}

import CodepadCore
import Foundation
import XCTest

@testable import Codepad

/// Line for line port of the Kotlin VectorRunner: the same ops, the same expect keys, the same messages.
final class VectorRunner {
  private final class Clock {
    var now: Int64 = 0
  }

  private let testCase: [String: Any]
  private let clock: Clock
  private let core: EditorCore
  private var changes: [(Change, ChangeOrigin)] = []
  private var lastResult: Any? = nil
  private var lastError: String? = nil

  // Created and attached by the first layout op. The core keeps its rows and gaps in step with the edits.
  private var viewport: Viewport? = nil
  private var anchor: Viewport.Anchor? = nil
  private var widthChanged = false

  // The flags the ops keep, the last state, the request the last op made and every id asked for so far.
  private var completionFlags: CompletionFlags = []
  private var completionState: CompletionState? = nil
  private var asked: CompletionRequest? = nil
  private var askedDelay = 0
  private var askedIds: [Int] = []
  private var keyResult: CompletionKeyResult? = nil
  // The id of the row the press op put a finger on, and the version of the list before the op.
  private var pressedId = -1
  private var versionBefore = 0
  private var snippetBefore = 0
  // The next popup op starts from its side and width, as a view does while its list is open.
  private var box: CompletionBox? = nil

  // Attached by the language op.
  private var engine: TestEngine? = nil

  init(_ testCase: [String: Any]) {
    self.testCase = testCase
    let clock = Clock()
    self.clock = clock
    core = EditorCore(testCase["text"] as? String ?? "", clock: { clock.now })
    core.onChange = { [weak self] change, origin in self?.changes.append((change, origin)) }
  }

  private func layout(_ op: [String: Any]) {
    let vp: Viewport
    if let existing = viewport {
      vp = existing
    } else {
      vp = Viewport()
      vp.attach(core)
      viewport = vp
    }
    let before = vp.textAreaWidth
    let insets = op["insets"] as? [Int] ?? [0, 0, 0, 0]
    vp.rowHeight = int(op, "rowHeight")
    vp.gutterWidth = int(op, "gutter")
    vp.textPadding = int(op, "padding")
    vp.wrap = bool(op, "wrap", false)
    _ = vp.resize(width: int(op, "width"), height: int(op, "height"))
    _ = vp.setInsets(top: insets[0], bottom: insets[1], left: insets[2], right: insets[3])
    widthChanged = vp.textAreaWidth != before
  }

  func run() {
    // A pending case pins behavior the engine does not have yet.
    if let pending = testCase["pending"] as? String, !pending.isEmpty {
      print("pending (\(pending)): \(testCase["name"] as? String ?? "")")
      return
    }
    defer {
      engine?.close()
      cp_test_set_indent_cap(Int64.min)
    }
    // No limit, so a busy machine gives the same answers.
    cp_test_set_indent_cap(0)
    let ops = testCase["ops"] as? [[String: Any]] ?? []
    for (i, op) in ops.enumerated() {
      lastResult = nil
      lastError = nil
      asked = nil
      keyResult = nil
      versionBefore = completionState?.version ?? 0
      snippetBefore = core.snippets.state.version
      apply(op)
      if let expect = op["expect"] as? [String: Any] {
        check(expect, "after op \(i + 1) (\(string(op, "op")))")
      }
    }
    if let expect = testCase["expect"] as? [String: Any] { check(expect, "at end") }
  }

  private func apply(_ op: [String: Any]) {
    let name = string(op, "op")
    switch name {
    case "replace":
      let origin = ChangeOrigin(rawValue: op["origin"] as? String ?? "api")!
      core.replace(int(op, "start"), int(op, "end"), string(op, "text"), origin: origin)
    case "setSelection": core.setSelection(anchor: int(op, "anchor"), head: int(op, "head"))
    case "selectAll": core.selectAll()
    case "move": core.move(unitOf(string(op, "unit")), forward: int(op, "dir") > 0, extend: bool(op, "extend", false))
    case "selectWord": core.selectWordAt(int(op, "offset"))
    case "type": core.typeText(string(op, "text"))
    case "insertText": core.insertText(repeated(op))
    case "setText": core.setText(string(op, "text"), keepHistory: bool(op, "keepHistory", false))
    case "backspace": core.backspace()
    case "delete": core.delete()
    case "undo": lastResult = core.undo()
    case "redo": lastResult = core.redo()
    case "enter": core.insertNewline()
    case "tab": core.tab()
    case "shiftTab": core.shiftTab()
    case "indent": core.indent()
    case "outdent": core.outdent()
    case "bracketMatch": lastResult = core.bracketMatch(snapshot: nil)
    case "search":
      do {
        try core.setSearch(
          SearchQuery(
            text: string(op, "text"), regex: bool(op, "regex", false), caseSensitive: bool(op, "caseSensitive", false),
            wholeWord: bool(op, "wholeWord", false)))
        core.ensureMatches()
        lastResult = core.matchCount
      } catch {
        lastError = (error as? SearchError)?.message ?? "invalid"
      }
    case "findNext": lastResult = core.findNext()
    case "findPrevious": lastResult = core.findPrevious()
    case "replaceCurrent": lastResult = core.replaceCurrent(string(op, "text"))
    case "replaceAll": lastResult = core.replaceAll(repeated(op))
    case "clearSearch": core.clearSearch()
    case "config":
      core.settings = EditorSettings(
        tabSize: op["tabSize"] as? Int ?? core.settings.tabSize,
        insertSpaces: op["insertSpaces"] as? Bool ?? core.settings.insertSpaces,
        autoIndent: op["autoIndent"] as? Bool ?? core.settings.autoIndent,
        autoCloseBrackets: op["autoCloseBrackets"] as? Bool ?? core.settings.autoCloseBrackets
      )
    case "offsetToPosition": lastResult = core.document.offsetToPosition(int(op, "offset"))
    case "positionToOffset": lastResult = core.document.positionToOffset(line: int(op, "line"), column: int(op, "column"))
    case "getLine": lastResult = core.document.lineString(int(op, "index"))
    case "wait": clock.now += Int64(int(op, "ms"))
    case "decorate":
      let items = (op["items"] as? [[String: Any]] ?? []).map(decorationOf)
      _ = core.setDecorations(items, revision: op["revision"] as? Int ?? -1)
    case "layout": layout(op)
    case "measure":
      guard let vp = viewport else { return XCTFail("measure before layout") }
      for line in measuredLines(op) { vp.measured(line[0], line[1], width: line[2]) }
    case "draw":
      guard let vp = viewport else { return XCTFail("draw before layout") }
      vp.beginDraw(scrollX: vp.scrollX, scrollY: vp.scrollY)
      lastResult = vp.measure(
        lines: measuredLines(op).joined().map { Int32($0) }, first: vp.firstVisibleLine(), last: vp.lastVisibleLine())
      vp.endDraw()
    case "scrollTo":
      if let vp = viewport { lastResult = vp.scrollTo(int(op, "x"), int(op, "y")) }
    case "scrollBy":
      if let vp = viewport { lastResult = vp.scrollTo(vp.scrollX + int(op, "dx"), vp.scrollY + int(op, "dy")) }
    case "reveal":
      if let vp = viewport {
        lastResult = vp.reveal(left: int(op, "left"), top: int(op, "top"), right: int(op, "right"), bottom: int(op, "bottom"))
      }
    case "pageReveal":
      let row = op["row"] as? [Int] ?? [0, 0]
      let visible = op["visible"] as? [Int] ?? [0, 0]
      let range = op["range"] as? [Int] ?? [0, 0]
      lastResult = Int(
        cp_page_reveal_delta(
          Int32(row[0]), Int32(row[1]), Int32(visible[0]), Int32(visible[1]), Int32(int(op, "keyboardTop")),
          Int32(int(op, "offset")), Int32(range[0]), Int32(range[1])))
    case "anchor": anchor = viewport?.anchor()
    case "restore": if let a = anchor { viewport?.restore(a) }
    case "resetRows": viewport?.resetRows()
    case "language":
      engine = TestEngine(core, string(op, "grammar"))
      engine?.settle()
    case "settle": engine?.settle()
    // One call per character, as a keyboard sends them.
    case "keys": for c in string(op, "text") { core.typeText(String(c)) }
    case "indentCap": cp_test_set_indent_cap(Int64(int(op, "micros")))
    case "indentParses":
      var stats = cp_indent_stats()
      cp_editor_indent_stats(core.document.handle, &stats)
      lastResult = Int(stats.parses)
    case "completions":
      core.completions.configure(
        CompletionConfig(
          enabled: bool(op, "enabled", true), builtIn: bool(op, "builtIn", false), provider: bool(op, "provider", false),
          triggerCharacters: op["signs"] as? String ?? "", minLength: op["minLength"] as? Int ?? 2))
      syncCompletions()
    case "typed":
      for c in string(op, "text") {
        core.typeText(String(c))
        syncCompletions(.typed)
      }
    case "compose":
      compose(int(op, "start"), int(op, "end"), string(op, "text"), whole: bool(op, "whole", false))
      syncCompletions(.typed)
    case "sync":
      keepCompletionFlags(op)
      var flags: CompletionFlags = bool(op, "typed", false) ? .typed : []
      if bool(op, "suspended", false) { flags.insert(.suspended) }
      syncCompletions(flags)
    case "show": took(core.completions.show(engine?.latest, completionFlags))
    case "hide":
      core.completions.hide()
      syncCompletions()
    case "select":
      core.completions.select(int(op, "row"))
      syncCompletions()
    case "key":
      keyResult = core.completions.key(keyOf(string(op, "key")), bool(op, "onScreen", false) ? .onScreen : [])
      syncCompletions()
    case "popup": popup(op)
    case "countLabel":
      let template = op["template"] as? String
      let n = int(op, "n")
      var counts = template.map { t in (1...100).map { t.replacingOccurrences(of: "#", with: String($0)) } } ?? []
      if let own = op["own"] as? String { counts[min(n, 100) - 1] = own }
      lastResult = CompletionLabels(counts: counts).count(n)
    case "labelRuns":
      let label = string(op, "label")
      var drawn = Array(label.utf16)
      for run in SuggestionText.matchedRuns(label, op["matched"] as? [Int] ?? []).reversed() {
        drawn.insert(contentsOf: "]".utf16, at: run.end)
        drawn.insert(contentsOf: "[".utf16, at: run.start)
      }
      lastResult = String(decoding: drawn, as: UTF16.self)
    case "scrollToRow":
      lastResult = Int(
        SuggestionLayout.scrollToRow(
          at: CGFloat(int(op, "at")), row: int(op, "row"), from: int(op, "from"), rows: int(op, "rows"),
          rowHeight: CGFloat(int(op, "rowHeight")), height: CGFloat(int(op, "height"))))
    case "kindLabel":
      let all = (Int32(0)...10).compactMap(CompletionKind.init(rawValue:))
      let kind = all.first { "\($0)" == string(op, "kind") }!
      lastResult = CompletionLabels(kinds: op["kinds"] as? [String] ?? []).kind(kind)
    // A finger goes down on a row. An accept with pressed is the same finger going up.
    case "press": pressedId = core.completions.rows(int(op, "row"), 1)[0].id
    case "accept":
      let id = (op["row"] as? Int).map { core.completions.rows($0, 1)[0].id } ?? -1
      lastResult = core.completions.accept(bool(op, "pressed", false) ? pressedId : id)
      // The views accept as input.
      syncCompletions(.typed)
    case "answer":
      let packed = packAnswer(op["items"] as? [[String: Any]] ?? [])
      let id = (op["request"] as? Int).map { askedIds[$0] } ?? askedIds.last ?? 0
      lastResult = core.completions.answer(
        id, items: packed.items, text: packed.text, incomplete: bool(op, "incomplete", false))
      syncCompletions()
    // Opens the list by hand and takes the one row of the answer.
    case "snippet":
      core.completions.configure(CompletionConfig(enabled: true, builtIn: false, provider: true))
      took(core.completions.show(engine?.latest, completionFlags))
      let packed = packAnswer([["label": "x", "insert": string(op, "text"), "filter": asked?.word ?? "", "snippet": true]])
      let answered = core.completions.answer(askedIds.last ?? 0, items: packed.items, text: packed.text, incomplete: false)
      XCTAssertTrue(answered, "nobody waits for the snippet")
      lastResult = core.completions.accept()
      syncCompletions(.typed)
    case "next": lastResult = core.snippets.move(forward: true)
    case "previous": lastResult = core.snippets.move(forward: false)
    case "endSnippet": core.snippets.end()
    default: XCTFail("op not implemented: \(name)")
    }
  }

  // The on-screen keyboard and the strip stay as the last sync op set them.
  private func keepCompletionFlags(_ op: [String: Any]) {
    completionFlags = bool(op, "onScreen", false) ? .onScreen : []
    if bool(op, "strip", false) { completionFlags.insert(.strip) }
  }

  private func syncCompletions(_ flags: CompletionFlags = []) {
    took(core.completions.sync(engine?.latest, completionFlags.union(flags)))
  }

  // A request is made as soon as the state names it, with no delay.
  private func took(_ state: CompletionState) {
    completionState = state
    if state.request == 0 || state.request == askedIds.last { return }
    askedIds.append(state.request)
    asked = core.completions.request(state.request)
    askedDelay = state.requestDelay
  }

  // What the keyboard sessions send for a composed word: only the part that differs, or the whole word as from Safari.
  private func compose(_ start: Int, _ end: Int, _ text: String, whole: Bool) {
    let old = Array(core.document.text(start, end).utf16)
    let new = Array(text.utf16)
    let head = whole ? 0 : zip(old, new).prefix { $0 == $1 }.count
    let tail = whole ? 0 : zip(old.dropFirst(head).reversed(), new.dropFirst(head).reversed()).prefix { $0 == $1 }.count
    if old != new {
      let inserted = String(decoding: new[head..<new.count - tail], as: UTF16.self)
      core.inputReplace(start + head, end - tail, inserted)
    }
    core.setSelection(anchor: start + new.count, head: start + new.count)
  }

  private func popup(_ op: [String: Any]) {
    let line = op["line"] as? [Double] ?? [0, 0]
    let free = op["free"] as? [Double] ?? [0, 0, 0, 0]
    let last = bool(op, "opens", false) ? nil : box
    box = CompletionBox.fit(
      CompletionSpace(
        wordX: double(op, "word"), lineTop: line[0], lineBottom: line[1], left: free[0], top: free[1], right: free[2],
        bottom: free[3], rowHeight: double(op, "row"), width: double(op, "width"), labelInset: double(op, "inset"),
        rows: int(op, "rows"), side: (op["side"] as? String).map(sideOf) ?? last?.side ?? .unplaced,
        lastWidth: last?.width ?? 0))
  }

  private func sideOf(_ name: String) -> CompletionSide {
    switch name {
    case "none": return .unplaced
    case "below": return .below
    case "above": return .above
    default:
      XCTFail("unknown side \(name)")
      return .unplaced
    }
  }

  // The buffer cp_completion_answer reads.
  private func packAnswer(_ list: [[String: Any]]) -> (items: [Int32], text: String) {
    var items: [Int32] = []
    var text = ""
    func add(_ value: Any?) -> Int32 {
      guard let s = value as? String else { return -1 }
      text += s
      return Int32(s.utf16.count)
    }
    for o in list {
      let lengths = ["label", "insert", "detail", "filter", "sort"].map { add(o[$0]) }
      let range = o["range"] as? [Int] ?? [-1, -1]
      let extra = o["extra"] as? [[Any]] ?? []
      let kind = Int32(o["kind"] as? Int ?? Int(CP_COMPLETION_TEXT))
      let snippet: Int32 = bool(o, "snippet", false) ? 1 : 0
      items += lengths
      items += [kind, snippet, Int32(range[0]), Int32(range[1]), Int32(extra.count)]
      for e in extra { items += [Int32(e[0] as! Int), Int32(e[1] as! Int), add(e[2])] }
    }
    return (items, text)
  }

  private func keyOf(_ name: String) -> CompletionKey {
    switch name {
    case "up": return .up
    case "down": return .down
    case "pageUp": return .pageUp
    case "pageDown": return .pageDown
    case "tab": return .tab
    case "enter": return .enter
    case "escape": return .escape
    default: fatalError("unknown key \(name)")
    }
  }

  private func decorationOf(_ o: [String: Any]) -> Decoration {
    switch string(o, "kind") {
    case "underline":
      let thickness = (o["thickness"] as? NSNumber)?.doubleValue ?? 1
      return .underline(Underline(start: int(o, "start"), end: int(o, "end"), color: 0, style: .solid, thickness: thickness, offset: 2))
    case "gap": return .gap(line: int(o, "line"), rows: int(o, "rows"))
    case "lineBackground": return .lineBackground(line: int(o, "line"), color: 0)
    default: fatalError("unknown decoration kind \(string(o, "kind"))")
    }
  }

  // Only what mapping changes: kind and range, or kind, line and rows.
  private func describe(_ d: Decoration) -> String {
    switch d {
    case .underline(let u): return "underline \(u.start) \(u.end)"
    case .gap(let line, let rows): return "gap \(line) \(rows)"
    case .lineBackground(let line, _): return "lineBackground \(line)"
    }
  }

  private func unitOf(_ name: String) -> TextMovement.Unit {
    switch name {
    case "char": return .char
    case "word": return .word
    case "lineStart": return .lineStart
    case "lineEnd": return .lineEnd
    case "docStart": return .docStart
    case "docEnd": return .docEnd
    default: fatalError("unknown unit \(name)")
    }
  }

  private func check(_ expect: [String: Any], _ at: String) {
    if let arr = expect["decorations"] as? [[String: Any]] {
      XCTAssertEqual(core.decorations.items.map(describe), arr.map { describe(decorationOf($0)) }, "decorations \(at)")
    }
    if let o = expect["gapRows"] as? [String: Int] {
      var expected: [Int: Int] = [:]
      for (k, v) in o { expected[Int(k)!] = v }
      XCTAssertEqual(core.decorations.gapRows(), expected, "gapRows \(at)")
    }
    if let v = expect["box"] as? [Double], let b = box {
      let place = [b.x, b.y, b.width, b.height]
      XCTAssertTrue(zip(place, v).allSatisfy { abs($0 - $1) < 1e-5 }, "box \(at): \(place) is not \(v)")
      XCTAssertEqual(b.side, sideOf(string(expect, "side")), "side \(at)")
      XCTAssertEqual(b.rows, int(expect, "shown"), "shown \(at)")
    }
    let doc = core.document
    if let v = expect["text"] as? String { XCTAssertEqual(doc.text(), v, "text \(at)") }
    if let v = expect["length"] as? Int { XCTAssertEqual(doc.length, v, "length \(at)") }
    if let v = expect["lineCount"] as? Int { XCTAssertEqual(doc.lineCount, v, "lineCount \(at)") }
    if let v = expect["revision"] as? Int { XCTAssertEqual(doc.revision, v, "revision \(at)") }
    if let s = expect["selection"] as? [String: Any] {
      XCTAssertEqual(core.selection, Selection(anchor: int(s, "anchor"), head: int(s, "head")), "selection \(at)")
    }
    if let p = expect["position"] as? [String: Any] {
      XCTAssertEqual(lastResult as? Position, Position(line: int(p, "line"), column: int(p, "column")), "position \(at)")
    }
    if let v = expect["canUndo"] as? Bool { XCTAssertEqual(core.canUndo, v, "canUndo \(at)") }
    if let v = expect["canRedo"] as? Bool { XCTAssertEqual(core.canRedo, v, "canRedo \(at)") }
    if let v = expect["offset"] as? Int { XCTAssertEqual(lastResult as? Int, v, "offset \(at)") }
    if let v = expect["line"] as? String { XCTAssertEqual(lastResult as? String, v, "line \(at)") }
    if let arr = expect["matches"] as? [[Int]] {
      XCTAssertEqual(core.matches, arr.flatMap { $0 }, "matches \(at)")
    }
    if expect.keys.contains("found") {
      if let f = expect["found"] as? [String: Any] {
        XCTAssertEqual(
          lastResult as? EditorCore.SearchHit, EditorCore.SearchHit(index: int(f, "index"), total: int(f, "total")),
          "found \(at)")
      } else {
        XCTAssertNil(lastResult as? EditorCore.SearchHit, "found \(at)")
      }
    }
    if let v = expect["result"] { checkResult(v, at) }
    if let v = expect["limited"] as? Bool { XCTAssertEqual(core.matchLimited, v, "limited \(at)") }
    if expect.keys.contains("brackets") {
      if expect["brackets"] is NSNull {
        XCTAssertNil(lastResult, "brackets \(at)")
      } else {
        let arr = expect["brackets"] as? [Int] ?? []
        let got = (lastResult as? (Int, Int)).map { [$0.0, $0.1] }
        XCTAssertEqual(got, arr, "brackets \(at)")
      }
    }
    if let list = expect["changes"] as? [[String: Any]] {
      XCTAssertEqual(changes.count, list.count, "change count \(at)")
      for (i, e) in list.enumerated() where i < changes.count {
        let (c, origin) = changes[i]
        XCTAssertEqual(c.start, int(e, "start"), "change \(i) start \(at)")
        XCTAssertEqual(c.end, int(e, "end"), "change \(i) end \(at)")
        XCTAssertEqual(c.inserted, string(e, "text"), "change \(i) text \(at)")
        XCTAssertEqual(origin.rawValue, string(e, "origin"), "change \(i) origin \(at)")
      }
    }
    if let v = expect["error"] as? Bool {
      if v {
        XCTAssertNotNil(lastError, "error expected \(at)")
      } else {
        XCTAssertNil(lastError, "no error expected \(at)")
      }
    }
    checkSnippet(expect, at)
    checkLayout(expect, at)
    checkCompletions(expect, at)
  }

  // stop is the current one or null, stops the ranges and flags of all: c for current, = for its copies, 0 for the last.
  private func checkSnippet(_ expect: [String: Any], _ at: String) {
    let state = core.snippets.state
    if expect.keys.contains("stop") {
      XCTAssertEqual(state.active ? [state.range.start, state.range.end] : nil, expect["stop"] as? [Int], "stop \(at)")
    }
    if let v = expect["hasPrevious"] as? Bool { XCTAssertEqual(state.hasPrevious, v, "hasPrevious \(at)") }
    if let v = expect["nextIsLast"] as? Bool { XCTAssertEqual(state.nextIsLast, v, "nextIsLast \(at)") }
    if let v = expect["stops"] as? [String] {
      let stops = core.snippets.stops.map { s in
        "\(s.range.start) \(s.range.end)" + (s.current ? " c" : "") + (s.copy ? " =" : "") + (s.last ? " 0" : "")
      }
      XCTAssertEqual(stops, v, "stops \(at)")
    }
    if let v = expect["snippetMoved"] as? Bool { XCTAssertEqual(state.version != snippetBefore, v, "snippetMoved \(at)") }
  }

  private func checkCompletions(_ expect: [String: Any], _ at: String) {
    guard completionState != nil else { return }
    // Ops that are not about the list, such as undo, leave the state to this sync.
    syncCompletions()
    let state = completionState!
    let rows = core.completions.rows(0, state.count)
    if expect.keys.contains("list") {
      XCTAssertEqual(state.open ? rows.map(\.label) : nil, expect["list"] as? [String], "list \(at)")
    }
    if let v = expect["selected"] as? Int { XCTAssertEqual(state.selected, v, "selected \(at)") }
    if let v = expect["loading"] as? Bool { XCTAssertEqual(state.loading, v, "loading \(at)") }
    if let v = expect["range"] as? [Int] { XCTAssertEqual([state.start, state.end], v, "range \(at)") }
    if let v = expect["byHand"] as? Bool { XCTAssertEqual(state.byHand, v, "byHand \(at)") }
    if let v = expect["strip"] as? Bool { XCTAssertEqual(state.strip, v, "strip \(at)") }
    if let v = expect["details"] as? [String] { XCTAssertEqual(rows.map(\.detail), v, "details \(at)") }
    if let v = expect["sources"] as? [String] { XCTAssertEqual(rows.map { "\($0.source)" }, v, "sources \(at)") }
    if let v = expect["kinds"] as? [String] { XCTAssertEqual(rows.map { "\($0.kind)" }, v, "kinds \(at)") }
    if let v = expect["matched"] as? [Int] { XCTAssertEqual(rows.first?.matched, v, "matched \(at)") }
    if let v = expect["indexes"] as? [Int] { XCTAssertEqual(rows.map(\.index), v, "indexes \(at)") }
    if let v = expect["moved"] as? Bool { XCTAssertEqual(state.version != versionBefore, v, "moved \(at)") }
    if let v = expect["key"] as? String { XCTAssertEqual(keyResult.map { "\($0)" }, v, "key \(at)") }
    if expect.keys.contains("asked") {
      let e = expect["asked"] as? [String: Any]
      XCTAssertEqual(asked?.word, e?["word"] as? String, "asked word \(at)")
      XCTAssertEqual(asked?.range.start, e?["start"] as? Int, "asked start \(at)")
      XCTAssertEqual(asked?.range.end, e?["end"] as? Int, "asked end \(at)")
      XCTAssertEqual(asked.map { "\($0.reason)" }, e?["reason"] as? String, "asked reason \(at)")
      if let v = e?["inside"] as? String { XCTAssertEqual(asked.map { "\($0.inside)" }, v, "asked inside \(at)") }
      if let v = e?["delay"] as? Int { XCTAssertEqual(askedDelay, v, "asked delay \(at)") }
      if let v = e?["line"] as? Int { XCTAssertEqual(asked?.position.line, v, "asked line \(at)") }
      if let v = e?["column"] as? Int { XCTAssertEqual(asked?.position.column, v, "asked column \(at)") }
      if let v = e?["revision"] as? Int { XCTAssertEqual(asked?.revision, v, "asked revision \(at)") }
      if let v = e?["language"] as? String { XCTAssertEqual(asked?.languageId, v, "asked language \(at)") }
    }
  }

  // (line, rows) or (line, rows, width) per measured line, with -1 for no width.
  private func measuredLines(_ op: [String: Any]) -> [[Int]] {
    (op["lines"] as? [[Int]] ?? []).map { $0.count > 2 ? $0 : $0 + [-1] }
  }

  private func checkLayout(_ expect: [String: Any], _ at: String) {
    guard let vp = viewport else { return }
    let h = vp
    // Read first, since asking for the gaps outside a draw must leave the scroll read after it alone.
    if let v = expect["gaps"] as? [[Int]] { XCTAssertEqual(vp.gaps().map { [$0.line, $0.top, $0.rows] }, v, "gaps \(at)") }
    if let v = expect["widthChanged"] as? Bool { XCTAssertEqual(widthChanged, v, "widthChanged \(at)") }
    if let v = expect["scroll"] as? [Int] { XCTAssertEqual([vp.scrollX, vp.scrollY], v, "scroll \(at)") }
    if let v = expect["maxScroll"] as? [Int] { XCTAssertEqual([vp.maxScrollX, vp.maxScrollY], v, "maxScroll \(at)") }
    if let v = expect["content"] as? [Int] { XCTAssertEqual([vp.contentWidth, vp.contentHeight], v, "content \(at)") }
    if let v = expect["visible"] as? [Int] { XCTAssertEqual([vp.firstVisibleLine(), vp.lastVisibleLine()], v, "visible \(at)") }
    if let v = expect["totalRows"] as? Int { XCTAssertEqual(h.totalRows, v, "totalRows \(at)") }
    for (k, v) in expect["rowStart"] as? [String: Int] ?? [:] { XCTAssertEqual(h.rowStart(Int(k)!), v, "rowStart \(k) \(at)") }
    for (k, v) in expect["lineAtRow"] as? [String: Int] ?? [:] { XCTAssertEqual(h.lineAtRow(Int(k)!), v, "lineAtRow \(k) \(at)") }
    for (k, v) in expect["isGapRow"] as? [String: Bool] ?? [:] { XCTAssertEqual(h.isGapRow(Int(k)!), v, "isGapRow \(k) \(at)") }
    for (k, v) in expect["lineTop"] as? [String: Int] ?? [:] { XCTAssertEqual(vp.lineTop(Int(k)!), v, "lineTop \(k) \(at)") }
  }

  // JSON booleans and integers both arrive as NSNumber; only a CFBoolean compares as a Bool.
  private func checkResult(_ expected: Any, _ at: String) {
    if let n = expected as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() {
      XCTAssertEqual(lastResult as? Bool, n.boolValue, "result \(at)")
    } else if let n = expected as? Int {
      XCTAssertEqual(lastResult as? Int, n, "result \(at)")
    } else if let text = expected as? String {
      XCTAssertEqual(lastResult as? String, text, "result \(at)")
    } else {
      XCTFail("result \(at): unsupported expectation \(expected)")
    }
  }

  private func int(_ o: [String: Any], _ key: String) -> Int {
    guard let v = o[key] as? Int else {
      XCTFail("missing int \(key)")
      return 0
    }
    return v
  }

  private func double(_ o: [String: Any], _ key: String) -> Double {
    guard let v = o[key] as? Double else {
      XCTFail("missing number \(key)")
      return 0
    }
    return v
  }

  private func string(_ o: [String: Any], _ key: String) -> String {
    guard let v = o[key] as? String else {
      XCTFail("missing string \(key)")
      return ""
    }
    return v
  }

  // The op's text, times over for one too long to write out.
  private func repeated(_ op: [String: Any]) -> String {
    String(repeating: string(op, "text"), count: op["times"] as? Int ?? 1)
  }

  private func bool(_ o: [String: Any], _ key: String, _ fallback: Bool) -> Bool {
    o[key] as? Bool ?? fallback
  }
}

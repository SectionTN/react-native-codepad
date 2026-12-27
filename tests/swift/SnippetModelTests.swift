import CodepadCore
import XCTest

@testable import Codepad

/// Random snippets and random edits on the core and on a plain model of them, which keeps the stops as marks in a list
/// of units and starts over from the rules at each step.
@MainActor
final class SnippetModelTests: XCTestCase {
  private struct Random: RandomNumberGenerator {
    var state: UInt64
    mutating func next() -> UInt64 {
      state &+= 0x9E37_79B9_7F4A_7C15
      var z = state
      z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
      z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
      return z ^ (z >> 31)
    }
    mutating func pick(_ n: Int) -> Int { Int(next() % UInt64(n)) }
  }

  private final class Clock {
    var now: Int64 = 0
  }

  // MARK: a snippet as a tree

  private indirect enum Node {
    case text(String)
    /// Its place in the source, its number and what it holds.
    case stop(Int, Int, [Node])
  }

  private var letter = 0
  private var places = 0

  /// A letter no text has yet, so an edit begins and ends where it says.
  private func fresh() -> String {
    letter += 1
    return String(Unicode.Scalar(0x4E00 + letter % 20_000)!)
  }

  /// Only numbers above floor go into a stop, so none lies in itself. 9 stands for the number 0.
  private func tree(_ random: inout Random, floor: Int, depth: Int) -> [Node] {
    (0..<random.pick(4) + 1).map { _ in
      if random.pick(3) == 0 || floor == 9 { return .text(random.pick(4) == 0 ? "." : fresh() + ".") }
      let number = min(9, floor + 1 + random.pick(4))
      let holds = depth < 3 && random.pick(2) == 0
      places += 1
      return .stop(places, number, holds ? tree(&random, floor: number, depth: depth + 1) : [])
    }
  }

  private func source(_ nodes: [Node]) -> String {
    nodes.map { node in
      switch node {
      case .text(let text): return text
      case .stop(_, let number, let inner):
        return inner.isEmpty ? "${\(number % 9)}" : "${\(number % 9):" + source(inner) + "}"
      }
    }.joined()
  }

  // MARK: the model

  private enum Mark: Equatable {
    case unit(UInt16)
    case open(Int)
    case close(Int)
  }

  private struct Level {
    let root: Int
    /// The ids in the order of the text.
    var ids: [Int]
    var current: Int
  }

  private struct State {
    var marks: [Mark] = []
    var levels: [Level] = []
    var number: [Int: Int] = [:]

    var text: [UInt16] {
      marks.compactMap {
        if case .unit(let u) = $0 { return u }
        return nil
      }
    }

    func range(_ id: Int) -> (start: Int, end: Int) {
      var at = 0
      var start = 0
      for mark in marks {
        if mark == .open(id) { start = at }
        if mark == .close(id) { return (start, at) }
        if case .unit = mark { at += 1 }
      }
      XCTFail("no stop \(id)")
      return (0, 0)
    }

    func around(_ id: Int, _ outer: Int) -> Bool {
      let open = marks.firstIndex(of: .open(outer))!
      let close = marks.firstIndex(of: .close(outer))!
      return open <= marks.firstIndex(of: .open(id))! && marks.firstIndex(of: .close(id))! <= close
    }

    func text(_ id: Int) -> [UInt16] {
      let (start, end) = range(id)
      return Array(text[start..<end])
    }

    mutating func drop(_ id: Int) {
      marks.removeAll { $0 == .open(id) || $0 == .close(id) }
      for l in levels.indices { levels[l].ids.removeAll { $0 == id } }
    }

    /// The word of an accept starts at start, in front of the level's current stop. What the user put there belongs to
    /// that stop, and the stops the word goes through lose what is behind start.
    mutating func reach(_ l: Int, _ start: Int) {
      let level = levels[l]
      let before = [level.root] + level.ids.prefix { $0 != level.current } + [level.current]
      let inside = Dictionary(uniqueKeysWithValues: before.map { id in (id, before.filter { around(id, $0) }) })
      let ranges = Dictionary(uniqueKeysWithValues: before.map { ($0, range($0)) })
      var moved: [Mark] = []
      var open: [Int] = []
      var cut: [Int] = []
      for id in before {
        while let last = open.last, !inside[id]!.contains(last) {
          moved.append(.close(last))
          open.removeLast()
        }
        let r = ranges[id]!
        let holds = inside[level.current]!.contains(id)
        if holds ? r.start > start : r.end > start && r.start >= start { moved.append(.open(id)) }
        if !holds, r.end > start {
          open.append(id)
          cut.append(id)
        }
      }
      moved += open.reversed().map { .close($0) }
      marks.removeAll { moved.contains($0) }
      var at = 0
      var i = 0
      while true {
        if case .unit = marks[i] {
          if at == start { break }
          at += 1
        }
        i += 1
      }
      marks.insert(contentsOf: moved, at: i)
      for id in cut.reversed() where levels[l].ids.contains(where: { $0 != id && number[$0] == number[id] }) { drop(id) }
    }

    /// Puts inserted in place of the units [start, end) that lie in the stop owner. The user typed over the units of over.
    mutating func edit(_ owner: Int, _ start: Int, _ end: Int, _ inserted: [Mark], over: Range<Int>? = nil) {
      let whole = range(owner)
      let typed = over ?? start..<end
      let all = whole.start < whole.end && typed.lowerBound <= whole.start && typed.upperBound >= whole.end
      var cut: [Int] = []
      for id in levels.flatMap(\.ids) where id != owner && marks.contains(.open(id)) && around(id, owner) {
        let r = range(id)
        let gone = r.start < r.end ? start <= r.start && r.end <= end : start < r.start && r.start < end
        // One that goes takes the ones in it along.
        if all || gone {
          for inner in levels.flatMap(\.ids) where inner != id && around(inner, id) { drop(inner) }
          drop(id)
        } else if start < r.end && r.start < end {
          cut.append(id)
        }
      }
      var at = 0
      var i = marks.firstIndex(of: .open(owner))! + 1
      at = whole.start
      while at < start {
        if case .unit = marks[i] { at += 1 }
        i += 1
      }
      // Behind the stops that end or stand here, in front of the first one that starts here with a text in it.
      while marks[i] != .close(owner) {
        if case .unit = marks[i] { break }
        if case .open(let id) = marks[i], !text(id).isEmpty { break }
        i += 1
      }
      var left = end - start
      var j = i
      while left > 0 {
        if case .unit = marks[j] {
          marks.remove(at: j)
          left -= 1
        } else {
          j += 1
        }
      }
      // The stops that lost their end stay in front of it.
      while start < end, case .close(let id) = marks[i], id != owner { i += 1 }
      marks.insert(contentsOf: inserted, at: i)
      // One that lost a part is no copy of the others any more, unless it still reads like them.
      for id in cut.reversed() {
        let level = levels.first { $0.ids.contains(id) }!
        let others = level.ids.filter { $0 != id && number[$0] == number[id] }
        guard let first = others.first(where: { !cut.contains($0) }) ?? others.first else { continue }
        if text(first) != text(id) { drop(id) }
      }
    }

    /// Writes the text of the changed stops into the linked ones until all agree.
    mutating func follow(_ level: Level, from first: Int) {
      // Copying can take stops away, so the ones there are read again each time.
      func ids() -> [Int] { levels.first { $0.root == level.root }!.ids }
      func outwards(_ id: Int) -> [Int] { ids().filter { around(id, $0) }.reversed() }
      let live = Set(outwards(level.current))
      var left = outwards(first)
      while !left.isEmpty {
        let id = left.removeFirst()
        guard ids().contains(id) else { continue }
        let wanted = text(id)
        for other in ids() where other != id && number[other] == number[id] && !live.contains(other) {
          guard ids().contains(other) else { continue }
          let old = text(other)
          if old == wanted { continue }
          let head = zip(old, wanted).prefix { $0 == $1 }.count
          let tail = zip(old.dropFirst(head).reversed(), wanted.dropFirst(head).reversed()).prefix { $0 == $1 }.count
          let start = range(other).start
          edit(other, start + head, start + old.count - tail, wanted[head..<wanted.count - tail].map { .unit($0) })
          left += outwards(other).dropFirst()
        }
      }
    }
  }

  private var state = State()
  private var nextId = 0

  /// The marks of a snippet, and its level when it has a numbered stop. Also where the caret goes without one.
  private func marks(_ nodes: [Node]) -> (marks: [Mark], count: Int, level: Level?, last: (Int, Int)?) {
    // The first one with a text is what the others repeat, or else the first that holds anything. Nothing inside a text
    // that is not used counts.
    var skipped: Set<Int> = []
    var sources: [Int: (place: Int, inner: [Node])] = [:]
    func find(_ nodes: [Node]) {
      for case .stop(let place, let number, let inner) in nodes
      where !inner.isEmpty && !skipped.contains(place) && sources[number] == nil {
        sources[number] = (place, inner)
        find(inner)
      }
    }
    func text(_ nodes: [Node]) -> String {
      nodes.map { node in
        switch node {
        case .text(let text): return text
        case .stop(_, let number, _): return text(sources[number]?.inner ?? [])
        }
      }.joined()
    }
    var empty: [Int: [Int]] = [:]
    func look(_ nodes: [Node]) {
      for case .stop(let place, let number, let inner) in nodes where !inner.isEmpty && !skipped.contains(place) {
        if text(sources[number]!.inner).isEmpty {
          if text(inner).isEmpty { empty[number, default: []].append(place) } else { skipped.formUnion(empty[number] ?? []) }
        }
        if sources[number]!.place == place { look(inner) }
      }
    }
    var before = -1
    while before != skipped.count {
      before = skipped.count
      sources = [:]
      empty = [:]
      find(nodes)
      look(nodes)
    }
    let root = nextId
    nextId += 1
    var ids: [Int] = []
    func build(_ nodes: [Node]) -> [Mark] {
      nodes.flatMap { node -> [Mark] in
        switch node {
        case .text(let text): return text.utf16.map { .unit($0) }
        case .stop(let place, let number, _):
          let id = nextId
          nextId += 1
          ids.append(id)
          state.number[id] = number % 9
          let source = sources[number]
          let content = source?.place == place ? build(source!.inner) : text(source?.inner ?? []).utf16.map { Mark.unit($0) }
          return [.open(id)] + content + [.close(id)]
        }
      }
    }
    let content = build(nodes)
    let numbered = ids.filter { state.number[$0]! > 0 }
    if let first = numbered.min(by: { state.number[$0]! < state.number[$1]! }) {
      return ([.open(root)] + content + [.close(root)], ids.count, Level(root: root, ids: ids, current: first), nil)
    }
    let plain = State(marks: content)
    let last = ids.first.map { plain.range($0) } ?? (plain.text.count, plain.text.count)
    let units = content.filter { if case .unit = $0 { return true } else { return false } }
    return (units, ids.count, nil, (last.0, last.1))
  }

  private func holds(_ id: Int, _ s: Selection) -> Bool {
    let r = state.range(id)
    return r.start <= s.min && s.max <= r.end
  }

  private func wellIn(_ id: Int, _ s: Selection) -> Bool {
    let r = state.range(id)
    if !s.isEmpty { return holds(id, s) }
    return r.start == r.end ? r.start == s.min : r.start < s.min && s.min < r.end
  }

  private func choose(_ s: Selection, byHand: Bool) {
    for l in state.levels.indices.reversed() {
      let level = state.levels[l]
      let inside = level.ids.filter { state.number[$0]! > 0 && holds($0, s) }
      // The first one in the text, then the first one inside it, and so on.
      func deepest(_ ids: [Int]) -> Int? {
        ids.first.map { first in ids.reduce(first) { found, id in state.around(id, found) ? id : found } }
      }
      var found: Int?
      if l + 1 < state.levels.count {
        // Around a snippet that goes on.
        let now = state.range(level.current)
        let inner = state.range(state.levels[l + 1].root)
        if inner.start < now.start || inner.end > now.end { end(l) }
        continue
      }
      if inside.contains(level.current) {
        found = level.current
        if byHand {
          let whole = state.range(level.current)
          let inner = level.ids.filter {
            $0 != level.current && state.number[$0]! > 0 && state.around($0, level.current) && wellIn($0, s)
              && state.range($0) != whole
          }
          found = deepest(inner) ?? level.current
        }
      } else {
        found = deepest(inside.filter { wellIn($0, s) }) ?? deepest(inside)
      }
      if let found {
        state.levels[l].current = found
      } else {
        end(l)
      }
    }
  }

  private func end(_ l: Int) {
    let level = state.levels.remove(at: l)
    for id in level.ids + [level.root] { state.marks.removeAll { $0 == .open(id) || $0 == .close(id) } }
  }

  private func followAll() {
    for level in state.levels.reversed() {
      let now = state.levels.first { $0.root == level.root }!
      state.follow(now, from: now.current)
    }
  }

  private var expected: [String] {
    func list(_ l: Int) -> [(start: Int, end: Int, flags: String, place: Int)] {
      let level = state.levels[l]
      let last = level.ids.first { state.number[$0] == 0 }
      var out = level.ids.map { id -> (start: Int, end: Int, flags: String, place: Int) in
        let r = state.range(id)
        var flags = ""
        if id == level.current, l == state.levels.count - 1 { flags += " c" }
        if id != level.current, state.number[id] == state.number[level.current] { flags += " =" }
        if id == last { flags += " 0" }
        return (r.start, r.end, flags, state.marks.firstIndex(of: .open(id))!)
      }
      if last == nil {
        let end = state.range(level.root).end
        out.append((end, end, " 0", state.marks.firstIndex(of: .close(level.root))!))
      }
      return out
    }
    return state.levels.indices.flatMap(list).sorted { $0.place < $1.place }.map { "\($0.start) \($0.end)\($0.flags)" }
  }

  // MARK: the test

  private func run(seed: UInt64, steps: Int) {
    var random = Random(state: seed)
    let clock = Clock()
    let front = "a.b\n"
    let core = EditorCore(front + ".c", clock: { clock.now })
    core.settings = EditorSettings(tabSize: 4, insertSpaces: true, autoIndent: false, autoCloseBrackets: false)
    core.setSelection(anchor: front.utf16.count, head: front.utf16.count)
    letter = 0
    nextId = 0
    state = State(marks: (front + ".c").utf16.map { .unit($0) })
    var undo: [State] = []
    var redo: [State] = []
    var log: [String] = []

    func edited() {
      undo.append(state)
      redo = []
      // More than a second between two edits, so each is an undo step.
      clock.now += 2000
    }
    func alive(_ old: State) -> State {
      var next = old
      let roots = Set(state.levels.map(\.root))
      next.number = state.number
      for level in old.levels where !roots.contains(level.root) {
        next.levels.removeAll { $0.root == level.root }
        for id in level.ids + [level.root] { next.marks.removeAll { $0 == .open(id) || $0 == .close(id) } }
      }
      return next
    }
    func accept() {
      let at = core.selection.head
      // The word around the caret, which can begin in front of the stop but ends where the stop does.
      let limit = state.levels.last.map { state.range($0.current).end } ?? at
      let first = at - state.text[..<at].reversed().prefix { $0 >= 0x4E00 }.count
      let behind = at + state.text[at..<limit].prefix { $0 >= 0x4E00 }.count
      let word = Array(state.text[first..<behind])
      // A suggestion often begins with the word, or with a part of it.
      let shared = random.pick(3) == 0 ? 0 : random.pick(2) == 0 ? word.count : random.pick(word.count + 1)
      let begins: [Node] = shared > 0 ? [.text(String(decoding: word.prefix(shared), as: UTF16.self))] : []
      // The list has no row for a suggestion that puts nothing in.
      let nodes = begins + tree(&random, floor: 0, depth: 0) + (random.pick(2) == 0 ? [] : [.text("..")])
      guard nodes.contains(where: { if case .text = $0 { return true } else { return false } }) else { return }
      let text = source(nodes)
      log.append("accept \(text) for \(first) \(behind)")
      var new = marks(nodes)
      let units = new.marks.filter { if case .unit = $0 { return true } else { return false } }
      if units == word.map({ .unit($0) }) {
        // The list has no row for the typed word either when nothing is left to fill in there.
        if new.count < 2 { return }
      } else {
        edited()
      }
      core.accept(text)
      if !state.levels.isEmpty {
        let same = zip(units, word).prefix { $0 == .unit($1) }.count
        // Once one stop goes back to the start of the word, those around it do too.
        var from = first + same
        var back: [Int] = []
        for l in state.levels.indices.reversed() where from < state.range(state.levels[l].current).start {
          back.append(l)
          from = first
        }
        for l in back.reversed() { state.reach(l, first) }
        var left = same
        new.marks.removeAll {
          guard left > 0, case .unit = $0 else { return false }
          left -= 1
          return true
        }
        state.edit(state.levels.last!.current, first + same, behind, new.marks, over: first..<behind)
      } else {
        var i = 0
        var left = at
        while left > 0 {
          if case .unit = state.marks[i] { left -= 1 }
          i += 1
        }
        state.marks.insert(contentsOf: new.marks, at: i)
      }
      if state.levels.count == 8, new.level != nil { end(0) }
      followAll()
      if let level = new.level {
        state.levels.append(level)
        let r = state.range(level.current)
        XCTAssertEqual(core.selection, Selection(anchor: r.start, head: r.end), "first stop")
      } else if let last = new.last {
        XCTAssertEqual(core.selection.max - core.selection.min, last.1 - last.0, "last stop")
        choose(core.selection, byHand: false)
      }
    }

    accept()
    for _ in 0..<steps {
      let live = state.levels.last
      switch random.pick(13) {
      case 0...3:
        guard let level = live else { break }
        let s = core.selection
        // A sign typed over a selection that ends in it would count as the old one.
        let text = s.isEmpty && random.pick(5) == 0 ? "." : fresh()
        log.append("type \(text) at \(s.min) \(s.max)")
        edited()
        core.typeText(text)
        state.edit(level.current, s.min, s.max, text.utf16.map { .unit($0) })
        followAll()
      case 4:
        guard let level = live else { break }
        let s = core.selection
        let r = state.range(level.current)
        guard !s.isEmpty || s.head > r.start else { break }
        log.append("backspace at \(s.min) \(s.max)")
        edited()
        core.backspace()
        state.edit(level.current, s.isEmpty ? s.min - 1 : s.min, s.max, [])
        followAll()
      case 5, 6:
        guard let level = live else { break }
        // A caret or a selection in the current stop.
        let r = state.range(level.current)
        let a = r.start + random.pick(r.end - r.start + 1)
        let b = random.pick(2) == 0 ? a : r.start + random.pick(r.end - r.start + 1)
        log.append("select \(a) \(b)")
        core.setSelection(anchor: a, head: b)
        choose(Selection(anchor: a, head: b), byHand: true)
      case 7:
        guard random.pick(4) == 0 else { break }
        let a = random.pick(core.document.length + 1)
        log.append("select anywhere \(a)")
        core.setSelection(anchor: a, head: a)
        choose(Selection(anchor: a, head: a), byHand: true)
      case 8, 9:
        guard let level = live else { break }
        let forward = random.pick(3) != 0
        log.append(forward ? "next" : "previous")
        XCTAssertTrue(core.snippets.move(forward: forward))
        let now = state.number[level.current]!
        let others = level.ids.filter {
          let number = state.number[$0]!
          return number > 0 && (forward ? number > now : number < now)
        }
        let numbers = others.map { state.number[$0]! }
        if let wanted = forward ? numbers.min() : numbers.max() {
          let to = others.first { state.number[$0] == wanted }!
          state.levels[state.levels.count - 1].current = to
          let r = state.range(to)
          XCTAssertEqual(core.selection, Selection(anchor: r.start, head: r.end), "moved to")
        } else if forward {
          let last = level.ids.first { state.number[$0] == 0 }.map { state.range($0) }
          let whole = state.range(level.root)
          let to = last ?? (start: whole.end, end: whole.end)
          XCTAssertEqual(core.selection, Selection(anchor: to.start, head: to.end), "last")
          end(state.levels.count - 1)
        }
        choose(core.selection, byHand: false)
      case 10:
        guard live != nil else { break }
        // The app edits in front of all or behind all.
        let ahead = random.pick(2) == 0
        let at = ahead ? 1 : core.document.length
        log.append("app at \(at)")
        edited()
        core.replace(at, at, "#")
        state.marks.insert(.unit(0x23), at: ahead ? 1 : state.marks.count)
      case 11:
        guard random.pick(2) == 0 else { break }
        let back = random.pick(3) != 0
        log.append(back ? "undo" : "redo")
        clock.now += 2000
        let done = back ? core.undo() : core.redo()
        XCTAssertEqual(done, back ? !undo.isEmpty : !redo.isEmpty)
        guard done else { break }
        let landing = alive(back ? undo.removeLast() : redo.removeLast())
        if back { redo.append(state) } else { undo.append(state) }
        state = landing
        choose(core.selection, byHand: false)
      default:
        guard live != nil, state.levels.count < 9 else { break }
        // Behind a sign there is no word, behind a letter there is one that can go back to in front of the stop.
        let s = core.selection
        let text = s.isEmpty && random.pick(2) == 0 ? "." : fresh()
        log.append("type \(text) at \(s.min) \(s.max)")
        edited()
        core.typeText(text)
        state.edit(live!.current, s.min, s.max, text.utf16.map { .unit($0) })
        followAll()
        accept()
      }
      let text = String(decoding: state.text, as: UTF16.self)
      let same = core.document.text() == text
      let stops = core.snippets.stops.map { stop in
        "\(stop.range.start) \(stop.range.end)" + (stop.current ? " c" : "") + (stop.copy ? " =" : "")
          + (stop.last ? " 0" : "")
      }
      if !same || stops != expected || core.snippets.state.active != !state.levels.isEmpty {
        XCTFail(
          """
          seed \(seed)
          \(log.joined(separator: "\n"))
          core  \(core.document.text())
          model \(text)
          core  \(stops)
          model \(expected)
          """)
        return
      }
    }
  }

  /// Letters typed in a row, composed words and deletes, all with copies. Each undo and redo gives a text that was there.
  func testUndoOfWordsWithCopiesGivesTextsThatWereThere() {
    let snippets = [
      "${1:i} $1 $1", "$1$1$1", "${1:ab} ${2:x $1 y} $2 $1", "${2:$1$1}$1 $2", "$1 ${1:a ${2:b}} $2",
      "\u{1F600}${1:\u{1F601}}$1",
    ]
    for seed in 1...600 {
      var random = Random(state: UInt64(seed))
      let clock = Clock()
      let core = EditorCore("front ", clock: { clock.now })
      core.settings = EditorSettings(tabSize: 4, insertSpaces: true, autoIndent: true, autoCloseBrackets: true)
      core.setSelection(anchor: 6, head: 6)
      core.accept(snippets[random.pick(snippets.count)])
      if random.pick(2) == 0 {
        let stops = core.snippets.stops
        let stop = stops[random.pick(stops.count)].range
        core.setSelection(anchor: stop.end, head: stop.end)
      }
      var seen: Set<String> = ["front ", core.document.text()]
      for _ in 0..<25 {
        clock.now += random.pick(6) == 0 ? 1500 : 100
        let caret = core.selection.max
        switch random.pick(12) {
        case 0...6: core.typeText(["a", "b", "\u{1F600}", "\u{1F601}", "(", " ", "\n"][random.pick(7)])
        case 7, 8: core.backspace()
        case 9: core.delete()
        default:
          core.history.beginGroup()
          for n in 0..<random.pick(4) { core.inputReplace(caret + n, caret + n, "k") }
          core.history.endGroup()
        }
        seen.insert(core.document.text())
      }
      let last = core.document.text()
      var steps = 0
      while core.undo() {
        steps += 1
        XCTAssertTrue(seen.contains(core.document.text()), "seed \(seed) undo \(steps): \(core.document.text())")
      }
      XCTAssertEqual(core.document.text(), "front ", "seed \(seed)")
      while core.redo() {
        XCTAssertTrue(seen.contains(core.document.text()), "seed \(seed) redo: \(core.document.text())")
      }
      XCTAssertEqual(core.document.text(), last, "seed \(seed)")
      if testRun!.failureCount > 0 { return }
    }
  }

  func testRandomSnippetsAndEditsMatchThePlainModel() {
    for seed in 1...400 {
      run(seed: UInt64(seed), steps: 40)
      if testRun!.failureCount > 0 { return }
    }
  }
}

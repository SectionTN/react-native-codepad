import Foundation

#if canImport(CodepadCore)
  import CodepadCore
#endif

struct CompletionConfig: Hashable, Sendable {
  var enabled = false
  /// Names in the file and the language's words.
  var builtIn = true
  /// The app answers requests.
  var provider = false
  /// The characters that ask the provider right away.
  var triggerCharacters = ""
  var minLength = 2
  /// What draws the list. The core does not read it.
  var display = CompletionDisplay.app
  var labels = CompletionLabels()
}

/// With `app` the app draws the list, which JavaScript calls none.
enum CompletionDisplay: Sendable {
  case auto, popup, strip, app
}

/// The texts of the list, empty while the app draws it.
struct CompletionLabels: Hashable, Sendable {
  private static let counted = 100

  var loading = ""
  var empty = ""
  /// What a screen reader says for 1 to 100 suggestions.
  var counts: [String] = []
  /// What it says for a kind, in the order of `CompletionKind`.
  var kinds: [String] = []
  /// The chip on the keyboard while a snippet goes on, and `done` when the next move ends it.
  var next = ""
  var done = ""

  func kind(_ kind: CompletionKind) -> String {
    let index = Int(kind.rawValue)
    return kinds.indices.contains(index) ? kinds[index] : ""
  }

  /// Above 100 the number takes the place of each 100 in the last text, in the digits of that text.
  func count(_ n: Int) -> String {
    let index = min(n, Self.counted) - 1
    guard counts.indices.contains(index) else { return "" }
    if n <= Self.counted { return counts[index] }
    var out = String.UnicodeScalarView()
    var run: [Unicode.Scalar] = []
    for scalar in counts[index].unicodeScalars {
      if scalar.properties.generalCategory == .decimalNumber {
        run.append(scalar)
      } else {
        out.append(contentsOf: Self.number(for: run, n))
        run = []
        out.append(scalar)
      }
    }
    out.append(contentsOf: Self.number(for: run, n))
    return String(out)
  }

  /// The run itself when it is not a 100 in the digits of one script.
  private static func number(for run: [Unicode.Scalar], _ n: Int) -> [Unicode.Scalar] {
    guard let first = run.first, let digit = first.properties.numericValue else { return run }
    let zero = Int(first.value) - Int(digit)
    let values = run.map { Int($0.value) - zero }
    guard values.allSatisfy({ (0...9).contains($0) }) else { return run }
    guard Array(values.drop { $0 == 0 }) == [1, 0, 0] else { return run }
    return String(n).utf8.compactMap { Unicode.Scalar(UInt32(zero + Int($0) - 48)) }
  }
}

/// What the keyboard and the screen look like at a sync.
struct CompletionFlags: OptionSet, Sendable {
  let rawValue: Int32

  /// A keyboard or `typeText` made the edits since the last sync.
  static let typed = CompletionFlags(rawValue: Int32(CP_COMPLETION_TYPED))
  static let onScreen = CompletionFlags(rawValue: Int32(CP_COMPLETION_ON_SCREEN))
  /// The keyboard composes text that is no word of the code.
  static let suspended = CompletionFlags(rawValue: Int32(CP_COMPLETION_SUSPENDED))
  /// A list opened now is drawn as a strip.
  static let strip = CompletionFlags(rawValue: Int32(CP_COMPLETION_STRIP))
}

/// The list as the core has it. While `open` is false only `loading`, `version` and the request say something.
struct CompletionState: Hashable, Sendable {
  let open: Bool
  let byHand: Bool
  let loading: Bool
  let strip: Bool
  let count: Int
  /// -1 without a highlight.
  let selected: Int
  let start: Int
  let end: Int
  /// Moves whenever something to draw changes.
  let version: Int
  /// The provider request to send, 0 for none.
  let request: Int
  /// Milliseconds to wait before `request(_:)`.
  let requestDelay: Int
}

enum CompletionKey: Int32, Sendable {
  case up, down, pageUp, pageDown, tab, enter, escape
}

enum CompletionKeyResult: Int32, Sendable {
  /// The key does what it does without a list.
  case pass
  case handled
  /// End the keyboard's word, then accept.
  case accept
}

enum CompletionSource: Int32, Sendable {
  case provider, name, word
}

enum CompletionKind: Int32, Sendable {
  case function, method, variable, constant, property, `class`, type, module, keyword, snippet, text
}

struct CompletionRow: Hashable, Sendable {
  let id: Int
  let source: CompletionSource
  let kind: CompletionKind
  /// Its place in the provider's answer, -1 for another source.
  let index: Int
  let label: String
  let detail: String
  /// The offsets in `label` that the typed letters matched.
  let matched: [Int]
}

struct CompletionRequest: Hashable, Sendable {
  enum Inside: Int32, Sendable {
    case code, string, comment, text
  }

  enum Reason: Int32, Sendable {
    case typing, character, manual
  }

  let id: Int
  /// The part of the word in front of the caret, while `range` is the whole word.
  let word: String
  let range: TextRange
  let position: Position
  let inside: Inside
  let reason: Reason
  let revision: Int
  /// The language at the caret, nil without one.
  let languageId: String?
}

/// The side of the caret's line the popup is on.
enum CompletionSide: Int32, Sendable {
  case unplaced, below, above
}

/// What the popup goes around and into, in points of the window with their fractions.
struct CompletionSpace: Hashable, Sendable {
  /// The left edge of the word, in right-to-left text too.
  var wordX: Double
  /// The line is all the rows the word is on when it wraps.
  var lineTop: Double
  var lineBottom: Double
  /// The free area: inside the safe area, above the keyboard and its offset.
  var left: Double
  var top: Double
  var right: Double
  var bottom: Double
  /// Whole pixels of the screen, so that the last row is not cut.
  var rowHeight: Double
  /// What the rows want, held to 180 to 420 and to the free width less 16.
  var width: Double
  /// From the popup's left edge to a label, the same while the list is open.
  var labelInset: Double
  var rows: Int
  /// The side of the last box while the list is open.
  var side = CompletionSide.unplaced
  /// The width of the last box while the list is open.
  var lastWidth = 0.0
}

/// Where the popup goes, in points of the window: 4 from the line and 8 inside the free area, less where a row fits only so.
struct CompletionBox: Hashable, Sendable {
  let x: Double
  let y: Double
  /// Of the rows, so a border goes outside.
  let width: Double
  /// 0 for a list with rows means no room, for a view that has its size, and the list has to close.
  let height: Double
  let side: CompletionSide
  /// The visible rows.
  let rows: Int

  /// Not rounded. To draw it, round the edge at the line to pixels and count the rows from there.
  static func fit(_ space: CompletionSpace) -> CompletionBox {
    var numbers = cp_completion_box_in()
    numbers.word_x = space.wordX
    numbers.line_top = space.lineTop
    numbers.line_bottom = space.lineBottom
    numbers.left = space.left
    numbers.top = space.top
    numbers.right = space.right
    numbers.bottom = space.bottom
    numbers.row_height = space.rowHeight
    numbers.width = space.width
    numbers.label_inset = space.labelInset
    numbers.last_width = space.lastWidth
    numbers.rows = Int32(clamping: space.rows)
    numbers.side = space.side.rawValue
    var box = cp_completion_box()
    cp_completion_fit_box(&numbers, &box)
    return CompletionBox(
      x: box.x, y: box.y, width: box.width, height: box.height, side: CompletionSide(rawValue: box.side)!,
      rows: Int(box.rows))
  }
}

/// The suggestions for the word at the caret of one editor, kept in the core. Main thread only.
final class Completions {
  private let document: Document
  private let edits: Edits

  init(_ document: Document, _ edits: Edits) {
    self.document = document
    self.edits = edits
  }

  func configure(_ config: CompletionConfig) {
    var c = cp_completion_config()
    c.enabled = config.enabled ? 1 : 0
    c.built_in = config.builtIn ? 1 : 0
    c.provider = config.provider ? 1 : 0
    c.min_length = Int32(clamping: config.minLength)
    let signs = Array(config.triggerCharacters.utf16)
    signs.withUnsafeBufferPointer { cp_completion_configure(document.handle, &c, $0.baseAddress, UInt32($0.count)) }
  }

  /// Once after each batch of edits, selection moves, and each snapshot, and after a call below that changes the list.
  func sync(_ snapshot: Snapshot?, _ flags: CompletionFlags) -> CompletionState {
    var state = cp_completion_state()
    cp_completion_sync(document.handle, snapshot?.pointer, flags.rawValue, &state)
    return Completions.state(state)
  }

  /// Opens the list at the caret, on an empty word too.
  func show(_ snapshot: Snapshot?, _ flags: CompletionFlags) -> CompletionState {
    var state = cp_completion_state()
    cp_completion_show(document.handle, snapshot?.pointer, flags.rawValue, &state)
    return Completions.state(state)
  }

  /// Closed until the next word.
  func hide() {
    cp_completion_hide(document.handle)
  }

  /// -1 for no highlight.
  func select(_ index: Int) {
    cp_completion_select(document.handle, Int32(clamping: index))
  }

  func key(_ key: CompletionKey, _ flags: CompletionFlags) -> CompletionKeyResult {
    CompletionKeyResult(rawValue: cp_completion_key(document.handle, key.rawValue, flags.rawValue))!
  }

  /// `id` is a row's id, -1 for the highlighted row, or the first one without a highlight.
  func accept(_ id: Int = -1) -> Bool {
    edits.run { cp_completion_accept(document.handle, Int32(clamping: id)) } != 0
  }

  func rows(_ first: Int, _ count: Int) -> [CompletionRow] {
    let from = Int32(clamping: first)
    let wanted = Int32(clamping: count)
    var units: UInt32 = 0
    let size = cp_completion_rows(document.handle, from, wanted, nil, 0, nil, 0, &units)
    if size == 0 { return [] }
    var ints = [Int32](repeating: 0, count: Int(size))
    var text = [UInt16](repeating: 0, count: Int(units))
    cp_completion_rows(document.handle, from, wanted, &ints, size, &text, units, &units)
    var rows: [CompletionRow] = []
    var at = 0
    var offset = 0
    func take(_ length: Int32) -> String {
      defer { offset += Int(length) }
      return String(decoding: text[offset..<offset + Int(length)], as: UTF16.self)
    }
    while at < ints.count {
      let matched = at + 7
      let end = matched + Int(ints[at + 6])
      rows.append(
        CompletionRow(
          id: Int(ints[at]), source: CompletionSource(rawValue: ints[at + 1])!,
          kind: CompletionKind(rawValue: ints[at + 2])!, index: Int(ints[at + 3]), label: take(ints[at + 4]),
          detail: take(ints[at + 5]),
          matched: ints[matched..<end].map(Int.init)))
      at = end
    }
    return rows
  }

  /// What to ask the provider, or nil when nobody waits for `id` any more. The answer's ranges belong to the text now.
  func request(_ id: Int) -> CompletionRequest? {
    var out = [Int32](repeating: 0, count: 7)
    var language: OpaquePointer?
    if cp_completion_request(document.handle, Int32(clamping: id), &out, &language) == 0 { return nil }
    let range = TextRange(start: Int(out[0]), end: Int(out[1]))
    let position = Position(line: Int(out[2]), column: Int(out[3]))
    let caret = document.positionToOffset(line: position.line, column: position.column)
    return CompletionRequest(
      id: id, word: document.text(range.start, caret), range: range, position: position,
      inside: CompletionRequest.Inside(rawValue: out[4])!, reason: CompletionRequest.Reason(rawValue: out[5])!,
      revision: Int(out[6]), languageId: language.map { String(cString: cp_language_id($0)) })
  }

  /// `items` and `text` as `cp_completion_answer` lays them out. False when nobody waits for `id` or they are malformed.
  func answer(_ id: Int, items: [Int32], text: String, incomplete: Bool) -> Bool {
    let units = Array(text.utf16)
    return items.withUnsafeBufferPointer { ints in
      units.withUnsafeBufferPointer {
        cp_completion_answer(
          document.handle, Int32(clamping: id), ints.baseAddress, UInt32(ints.count), $0.baseAddress, UInt32($0.count),
          incomplete ? 1 : 0)
      }
    } != 0
  }

  private static func state(_ s: cp_completion_state) -> CompletionState {
    CompletionState(
      open: s.open != 0, byHand: s.by_hand != 0, loading: s.loading != 0, strip: s.strip != 0, count: Int(s.count),
      selected: Int(s.selected), start: Int(s.start), end: Int(s.end), version: Int(s.version), request: Int(s.request),
      requestDelay: Int(s.request_delay))
  }
}

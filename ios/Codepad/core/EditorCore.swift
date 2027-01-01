import Foundation

#if canImport(CodepadCore)
  import CodepadCore
#endif

/// The calls under way that can change the text or the selection. One can make several changes, and `done` follows the
/// outermost one.
final class Edits {
  var done: ((_ changedText: Bool) -> Void)?
  private var depth = 0
  private var changed = false

  func run<T>(_ block: () throws -> T) rethrows -> T {
    depth += 1
    defer { end() }
    return try block()
  }

  func textChanged() { changed = true }

  private func end() {
    depth -= 1
    if depth > 0 { return }
    let changedText = changed
    changed = false
    done?(changedText)
  }
}

/// The editing state behind one editor, kept in the core: document, selection, history and settings. Only the main
/// thread mutates it. Other threads read under `read`.
final class EditorCore: @unchecked Sendable {
  /// What the core's callbacks reach through their context. The document keeps it alive as long as the core.
  private final class Host {
    let clock: () -> Int64
    weak var core: EditorCore?

    init(clock: @escaping () -> Int64) {
      self.clock = clock
    }
  }

  let document: Document
  private let edits: Edits
  let history: UndoManager
  let decorations: DecorationSet
  let completions: Completions
  let snippets: Snippets

  var settings = EditorSettings() {
    didSet { pushSettings() }
  }

  var onChange: ((Change, ChangeOrigin) -> Void)?
  var onSelectionChange: ((Selection) -> Void)?

  /// Once after each edit or move of the caret, when the copies of a linked stop are in the text too.
  var onEdit: ((_ changedText: Bool) -> Void)? {
    get { edits.done }
    set { edits.done = newValue }
  }

  // Where the block of changes(during:) that runs now has its changes noted.
  private var noted: [SidedChange]?

  // The caret after the last change or move, and the revision of that change.
  private var caret = 0
  private var told = 0

  /// The change that `onChange` tells of now.
  private(set) var made: SidedChange?

  // The first change the edit in progress reported, so it can return it. An edit from a listener gets its own.
  private var firstChange: Change?

  init(_ initialText: String = "", clock: @escaping () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) }) {
    let host = Host(clock: clock)
    var callbacks = cp_editor_host()
    callbacks.ctx = Unmanaged.passUnretained(host).toOpaque()
    callbacks.now_millis = { ctx in
      Unmanaged<Host>.fromOpaque(ctx!).takeUnretainedValue().clock()
    }
    callbacks.on_change = { ctx, change, removed, inserted, origin in
      Unmanaged<Host>.fromOpaque(ctx!).takeUnretainedValue().core?.changed(change!.pointee, removed, inserted, origin)
    }
    callbacks.on_selection = { ctx, anchor, head in
      let core = Unmanaged<Host>.fromOpaque(ctx!).takeUnretainedValue().core
      core?.selected(Selection(anchor: Int(anchor), head: Int(head)))
    }
    document = Document(initialText, host: callbacks, context: host)
    edits = Edits()
    history = UndoManager(document, edits)
    decorations = DecorationSet(document)
    completions = Completions(document, edits)
    snippets = Snippets(document, edits)
    host.core = self
    pushSettings()
  }

  var selection: Selection {
    let packed = cp_editor_selection(document.handle)
    return Selection(anchor: Int(Int32(truncatingIfNeeded: packed >> 32)), head: Int(Int32(truncatingIfNeeded: packed)))
  }

  var canUndo: Bool { history.canUndo }
  var canRedo: Bool { history.canRedo }

  /// Synchronous reads from the JS thread. Writers hold the lock only while the core swaps the text.
  func read<T>(_ body: () throws -> T) rethrows -> T {
    cp_editor_lock_shared(document.handle)
    defer { cp_editor_unlock_shared(document.handle) }
    return try body()
  }

  /// Runs calls that are one edit for `onEdit`.
  func edit<T>(_ block: () throws -> T) rethrows -> T { try edits.run(block) }

  /// Runs `block` and returns every change made meanwhile, for the offsets that were worked out before it.
  func changes(during block: () -> Void) -> [SidedChange] {
    let outer = noted
    noted = []
    caret = selection.head
    told = document.revision
    block()
    let own = noted ?? []
    noted = outer.map { $0 + own }
    return own
  }

  @discardableResult
  func replace(_ start: Int, _ end: Int, _ text: String, origin: ChangeOrigin = .api) -> Change {
    applyChange(start, end, text, origin: origin, typing: false, caretAfter: false)
  }

  /// Every mutation goes through here. `typing` marks single key input that may coalesce in the history.
  /// `caretAfter` puts a collapsed caret after the inserted text instead of mapping the selection.
  @discardableResult
  func applyChange(_ start: Int, _ end: Int, _ text: String, origin: ChangeOrigin, typing: Bool, caretAfter: Bool) -> Change {
    let outer = firstChange
    firstChange = nil
    defer { firstChange = outer }
    let units = Array(text.utf16)
    return edit {
      units.withUnsafeBufferPointer {
        cp_editor_replace(
          document.handle, Document.unsigned(start), Document.unsigned(end), $0.baseAddress, UInt32($0.count),
          EditorCore.code(origin), typing ? 1 : 0, caretAfter ? 1 : 0)
      }
      return firstChange!
    }
  }

  func insertText(_ text: String, origin: ChangeOrigin = .api) {
    let units = Array(text.utf16)
    edit {
      units.withUnsafeBufferPointer {
        cp_editor_insert(document.handle, $0.baseAddress, UInt32($0.count), EditorCore.code(origin))
      }
    }
  }

  /// A keyboard edit. The selection maps through the change like any edit. Single unit deletes coalesce like typed backspaces.
  @discardableResult
  func inputReplace(_ start: Int, _ end: Int, _ text: String, typing: Bool = false) -> Change {
    applyChange(start, end, text, origin: .input, typing: typing, caretAfter: false)
  }

  func setText(_ text: String, keepHistory: Bool = false) {
    let units = Array(text.utf16)
    edit {
      units.withUnsafeBufferPointer {
        cp_editor_set_text(document.handle, $0.baseAddress, UInt32($0.count), keepHistory ? 1 : 0)
      }
    }
  }

  /// Replaces the decorations. `revision` is the document revision they were computed for, below zero for the
  /// current one. False when the edits since then are no longer known, which keeps the current set.
  @discardableResult
  func setDecorations(_ items: [Decoration], revision: Int) -> Bool {
    decorations.replace(items, revision: revision)
  }

  func typeText(_ text: String) {
    let units = Array(text.utf16)
    edit { units.withUnsafeBufferPointer { cp_editor_type(document.handle, $0.baseAddress, UInt32($0.count)) } }
  }

  func insertNewline() { command(CP_CMD_NEWLINE) }
  func tab() { command(CP_CMD_TAB) }
  func shiftTab() { command(CP_CMD_SHIFT_TAB) }
  func indent() { command(CP_CMD_INDENT) }
  func outdent() { command(CP_CMD_OUTDENT) }
  func backspace() { command(CP_CMD_BACKSPACE) }
  func delete() { command(CP_CMD_DELETE) }
  func selectAll() { command(CP_CMD_SELECT_ALL) }

  @discardableResult
  func undo() -> Bool { command(CP_CMD_UNDO) }

  @discardableResult
  func redo() -> Bool { command(CP_CMD_REDO) }

  func setSelection(anchor: Int, head: Int) {
    edit { cp_editor_set_selection(document.handle, Int32(clamping: anchor), Int32(clamping: head)) }
  }

  func move(_ unit: TextMovement.Unit, forward: Bool, extend: Bool) {
    edit { cp_editor_move(document.handle, unit.rawValue, forward ? 1 : 0, extend ? 1 : 0) }
  }

  func selectWordAt(_ offset: Int) {
    edit { cp_editor_select_word_at(document.handle, Document.unsigned(offset)) }
  }

  func bracketMatch(snapshot: Snapshot?) -> (Int, Int)? {
    BracketMatcher.match(document, caret: selection.head, snapshot: snapshot)
  }

  struct SearchHit: Equatable, Sendable {
    let index: Int
    let total: Int

    init(index: Int, total: Int) {
      self.index = index
      self.total = total
    }
  }

  var searchActive: Bool { cp_editor_search_active(document.handle) != 0 }

  /// The matches as start and end pairs, computed on the calling thread when stale.
  var matches: [Int] {
    let count = Int(cp_editor_matches(document.handle, nil, 0))
    if count == 0 { return [] }
    var out = [Int32](repeating: 0, count: count)
    cp_editor_matches(document.handle, &out, UInt32(count))
    return out.map(Int.init)
  }

  var matchCount: Int { Int(cp_editor_match_count(document.handle)) }

  /// True when a match attempt hit PCRE2's match limit, so the matches stop there.
  var matchLimited: Bool { cp_editor_match_limited(document.handle) != 0 }

  /// True while a query is active and its matches belong to an older revision.
  var searchStale: Bool { cp_editor_search_stale(document.handle) != 0 }

  /// An invalid regex throws before any state changes, except that it clears the search. The matches stay stale
  /// until something asks for them or acceptMatches lands.
  func setSearch(_ query: SearchQuery) throws {
    var flags: Int32 = 0
    if query.regex { flags |= Int32(CP_SEARCH_REGEX) }
    if query.caseSensitive { flags |= Int32(CP_SEARCH_CASE) }
    if query.wholeWord { flags |= Int32(CP_SEARCH_WORD) }
    var error = [CChar](repeating: 0, count: 512)
    let units = Array(query.text.utf16)
    let ok = units.withUnsafeBufferPointer {
      cp_editor_set_search(document.handle, $0.baseAddress, UInt32($0.count), flags, &error, UInt32(error.count))
    }
    if ok == 0 {
      let bytes = error.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }
      throw SearchError(message: String(decoding: bytes, as: UTF8.self))
    }
  }

  func clearSearch() {
    cp_editor_clear_search(document.handle)
  }

  /// Computes the matches on the calling thread when they are stale.
  func ensureMatches() {
    cp_editor_matches(document.handle, nil, 0)
  }

  /// The compiled query for a search worker, or nil without a search.
  func compiledSearch() -> CompiledSearch? {
    cp_editor_search_query(document.handle).map(CompiledSearch.init)
  }

  /// The current text for a worker, unchanged by later edits.
  func textSnapshot() -> TextSnapshot {
    TextSnapshot(cp_editor_text(document.handle)!)
  }

  /// Stores matches computed elsewhere. False when the document moved on since `revision`.
  func acceptMatches(revision: Int, matches: [Int], limited: Bool) -> Bool {
    let pairs = matches.map { Int32(clamping: $0) }
    return pairs.withUnsafeBufferPointer {
      cp_editor_accept_matches(
        document.handle, Int32(clamping: revision), $0.baseAddress, UInt32($0.count), limited ? 1 : 0)
    } != 0
  }

  func findNext() -> SearchHit? { find(forward: true) }

  func findPrevious() -> SearchHit? { find(forward: false) }

  func replaceCurrent(_ text: String) -> Bool {
    let units = Array(text.utf16)
    return edit {
      units.withUnsafeBufferPointer { cp_editor_replace_current(document.handle, $0.baseAddress, UInt32($0.count)) } != 0
    }
  }

  func replaceAll(_ text: String) -> Int {
    let units = Array(text.utf16)
    return edit {
      Int(units.withUnsafeBufferPointer { cp_editor_replace_all(document.handle, $0.baseAddress, UInt32($0.count)) })
    }
  }

  private func find(forward: Bool) -> SearchHit? {
    var index: Int32 = 0
    var total: Int32 = 0
    if edit({ cp_editor_find(document.handle, forward ? 1 : 0, &index, &total) }) == 0 { return nil }
    return SearchHit(index: Int(index), total: Int(total))
  }

  @discardableResult
  private func command(_ command: Int) -> Bool {
    edit { cp_editor_command(document.handle, Int32(command)) } != 0
  }

  private func pushSettings() {
    var s = cp_settings()
    s.tab_size = Int32(clamping: settings.tabSize)
    s.insert_spaces = settings.insertSpaces ? 1 : 0
    s.auto_indent = settings.autoIndent ? 1 : 0
    s.auto_close = settings.autoCloseBrackets ? 1 : 0
    cp_editor_set_settings(document.handle, &s)
  }

  private func changed(
    _ c: cp_change, _ removed: UnsafePointer<UInt16>?, _ inserted: UnsafePointer<UInt16>?, _ origin: Int32
  ) {
    let change = Change(
      start: Int(c.start),
      removed: EditorCore.string(removed, Int(c.removed_len)),
      inserted: EditorCore.string(inserted, Int(c.inserted_len)),
      revision: Int(c.revision))
    if firstChange == nil { firstChange = change }
    let made = sided(change)
    self.made = made
    noted?.append(made)
    edits.textChanged()
    onChange?(change, EditorCore.origin(origin))
    self.made = nil
  }

  private func sided(_ change: Change) -> SidedChange {
    let before = caret
    caret = selection.head
    told = change.revision
    // One that only puts text in right at the caret was made in front of it when it moved it.
    return SidedChange(change: change, beforeCaret: change.end <= before && (change.start < before || caret != before))
  }

  // It comes before the change of the edit in progress, so what a listener edits here must not pass for that change.
  private func selected(_ selection: Selection) {
    let own = firstChange
    defer { firstChange = own }
    // The core tells of a caret that an edit moves before it tells of the edit, which still needs the old one.
    if document.revision == told { caret = selection.head }
    onSelectionChange?(selection)
  }

  private static func string(_ units: UnsafePointer<UInt16>?, _ count: Int) -> String {
    guard let units, count > 0 else { return "" }
    return String(decoding: UnsafeBufferPointer(start: units, count: count), as: UTF16.self)
  }

  private static func code(_ origin: ChangeOrigin) -> Int32 {
    switch origin {
    case .input: return Int32(CP_ORIGIN_INPUT)
    case .api: return Int32(CP_ORIGIN_API)
    case .undo: return Int32(CP_ORIGIN_UNDO)
    case .redo: return Int32(CP_ORIGIN_REDO)
    }
  }

  private static func origin(_ code: Int32) -> ChangeOrigin {
    switch Int(code) {
    case Int(CP_ORIGIN_INPUT): return .input
    case Int(CP_ORIGIN_UNDO): return .undo
    case Int(CP_ORIGIN_REDO): return .redo
    default: return .api
    }
  }
}

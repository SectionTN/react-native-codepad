import CoreGraphics
import Foundation

/// The list as an app hears about it: its first rows and how many there are in `total`. A closed one has no rows.
struct CompletionList: Equatable, Sendable {
  var open: Bool
  var rows: [CompletionRow]
  var total: Int
  var selected: Int
  var start: Int
  var end: Int
  /// Where the word starts, in the coordinates of the caret's rect.
  var place: CGRect
  var loading: Bool
}

/// A task that waits for its delay.
protocol CompletionTask {
  func cancel()
}

extension DispatchWorkItem: CompletionTask {
  static func onMain(after millis: Int, _ task: @escaping @MainActor () -> Void) -> DispatchWorkItem {
    let item = DispatchWorkItem { MainActor.assumeIsolated { task() } }
    DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(millis), execute: item)
    return item
  }
}

/// The editor around the list.
@MainActor
protocol CompletionHost: AnyObject {
  /// The latest one, nil before the first.
  var snapshot: Snapshot? { get }

  /// The app's listener for the list, nil without one.
  var listener: ((CompletionList) -> Void)? { get }

  /// True while the keyboard holds marked text, which iOS uses for scripts and accents that are not finished.
  var suspended: Bool { get }

  /// Whether a list the editor draws would open as a strip now.
  var strip: Bool { get }

  func schedule(after millis: Int, _ task: @escaping @MainActor () -> Void) -> any CompletionTask

  /// `textBefore` is the line up to the caret.
  func request(_ request: CompletionRequest, textBefore: String)

  /// Nobody waits for the last request any more.
  func dropRequest()

  /// Where an offset is in the frame just drawn, nil when its line is not laid out.
  func place(at offset: Int) -> CGRect?

  /// The list changed, so the next frame has something to report.
  func changed()
}

/// Keeps the core's suggestion list in step with the input and tells the app about it.
@MainActor
final class CompletionController {
  /// What a call of a keyboard, a key or the app's `typeText` does.
  enum Input {
    /// Puts in what the user types.
    case text
    /// Deletes, corrects, selects or marks. UIKit sends these in groups, with no sign where one ends.
    case edit
    case paste
  }

  /// The word as it was when a list opened, another object for each list.
  final class Opening {
    let start: Int
    let end: Int

    init(start: Int, end: Int) {
      self.start = start
      self.end = end
    }
  }

  /// Some rows of the list from `first` on, as they were at `version`.
  private struct Rows {
    var version = -1
    var first = 0
    var rows: [CompletionRow] = []
  }

  /// The most rows an app gets, so a long list costs a key no more than a short one.
  static let sentRows = 100
  private static let pageRows = 40

  /// What is left of a sum of fractions is no move.
  private static let still: CGFloat = 0.1

  private static let closed = CompletionState(
    open: false, byHand: false, loading: false, strip: false, count: 0, selected: -1, start: 0, end: 0, version: 0,
    request: 0, requestDelay: 0)

  /// Whether the last text or key came from the keyboard on the screen, a guess until the first one. Set for each one.
  var onScreen = true { didSet { touched = nil } }

  var open: Bool { state.open }

  /// The list as the core has it since the last sync, which belongs to an older text while `stale`.
  var current: CompletionState { state }

  /// A finger or the keyboard on the screen is what the person uses now, and not a mouse or keys.
  var byTouch: Bool { touched ?? onScreen }

  private(set) var enabled = false
  private(set) var opening = Opening(start: 0, end: 0)

  /// The last list was sent away, by Escape, a blur or the app, and did not end with its word.
  private(set) var dismissed = false

  private let core: EditorCore
  private let host: any CompletionHost
  private var state = CompletionController.closed

  // The editor draws the list, so it is read without a listener too and the highlight reaches every row.
  private var drawn = false

  // The last pointer was a finger or a pen, nil once a key or text came after it.
  private var touched: Bool?

  /// Something changed since the last sync.
  private(set) var stale = false

  // The last call that changed it, nil for the app or a finger, and whether any of them put in text.
  private var last: Input?
  private var typed = false

  // How many input calls are under way, one inside the other, and whether the list was hidden during them.
  private var depth = 0
  private var hidden = false

  // The request that waits for its delay, and the one the app works on.
  private var waiting = 0
  private var asked = 0
  private var timer: (any CompletionTask)?

  // One whose delay ended between two calls of a keyboard.
  private var due = 0

  // What the last event said.
  private var sentVersion = CompletionController.closed.version
  private var told = false
  private var rows: [CompletionRow] = []
  private var place = CGRect.zero

  // The first rows, and a page of the others around the last one asked for.
  private var first = Rows()
  private var page = Rows()

  init(core: EditorCore, host: any CompletionHost) {
    self.core = core
    self.host = host
  }

  func configure(_ config: CompletionConfig) {
    if !config.enabled && !enabled { return }
    enabled = config.enabled
    let before = drawn
    drawn = config.enabled && config.display != .app
    // The core does not hear who draws the list, and an open one would keep the highlight and the keys of a strip.
    if drawn != before {
      var off = config
      off.enabled = false
      core.completions.configure(off)
    }
    core.completions.configure(config)
    stale = true
    flush()
  }

  /// The text or the caret changed. The sync follows in the next frame, or before a call that needs it.
  func touch() {
    if !enabled { return }
    stale = true
    if depth == 0 { last = nil }
  }

  /// A frame follows, so a parse that lands between two calls of a keyboard waits for the second one.
  func afterSnapshot() {
    if enabled { stale = true }
  }

  /// An edit belongs to the call after it. Whatever else came before is synced first.
  func beginInput() {
    if depth == 0 && last != .edit { flush() }
    depth += 1
  }

  func endInput(_ input: Input) {
    depth -= 1
    if depth > 0 { return }
    if stale {
      last = input
      if input == .text && !hidden { typed = true }
    }
    hidden = false
  }

  /// The only sync there is, once per frame at most, since each one uses up the letter that would open the list.
  func flush() {
    if !stale || depth > 0 { return }
    let flags = typed ? flags().union(.typed) : flags()
    stale = false
    typed = false
    last = nil
    took(core.completions.sync(host.snapshot, flags))
    if due != 0 { ask(due) }
  }

  /// A finger, a pen or a mouse button went down on the editor or its list.
  func pointerDown(mouse: Bool) {
    touched = !mouse
  }

  /// `page` is how many rows show, by which Page Up and Page Down move. With 0 they move as the core does.
  func key(_ key: CompletionKey, page: Int = 0) -> CompletionKeyResult {
    flush()
    if !open { return .pass }
    let before = state.selected
    let result = core.completions.key(key, flags())
    if key == .escape && result == .handled { dismissed = true }
    resync()
    if page > 0 && open && result == .handled {
      if key == .pageDown { highlight(min(before + page, state.count - 1)) }
      if key == .pageUp { highlight(max(before - page, 0)) }
    }
    // An app draws the rows it was sent, so the highlight wraps at the last of those.
    if !drawn && open && state.selected >= Self.sentRows { highlight(key == .down ? 0 : Self.sentRows - 1) }
    return result
  }

  func show() {
    if !enabled { return }
    took(core.completions.show(host.snapshot, flags()))
  }

  /// What was typed until now opens nothing either, a call under way included.
  func hide() {
    if !enabled { return }
    flush()
    typed = false
    hidden = depth > 0
    dismissed = true
    core.completions.hide()
    resync()
  }

  /// `index` is a row of the last event, -1 for no highlight.
  func select(_ index: Int) {
    if last != .edit { flush() }
    if !open { return }
    if index == -1 { return highlight(-1) }
    guard rows.indices.contains(index) else { return }
    let id = rows[index].id
    if let now = head().firstIndex(where: { $0.id == id }) { highlight(now) }
  }

  /// `index` is a row of the list as it is now. A strip has no highlight, since Tab takes its first chip.
  func highlight(_ index: Int) {
    if state.strip { return }
    core.completions.select(index)
    resync()
  }

  /// The first rows, read once for each change. A closed list keeps its last ones, for a strip that stays a moment.
  func head() -> [CompletionRow] {
    if state.open && first.version != state.version {
      first = Rows(version: state.version, rows: core.completions.rows(0, Self.sentRows))
    }
    return first.rows
  }

  /// The row at `index`. The ones behind `head` are read a page at a time.
  func row(at index: Int) -> CompletionRow? {
    if index < Self.sentRows {
      let rows = head()
      return rows.indices.contains(index) ? rows[index] : nil
    }
    if state.open && (page.version != state.version || !page.rows.indices.contains(index - page.first)) {
      let from = max(Self.sentRows, index - Self.pageRows / 2)
      page = Rows(version: state.version, first: from, rows: core.completions.rows(from, Self.pageRows))
    }
    let at = index - page.first
    return page.rows.indices.contains(at) ? page.rows[at] : nil
  }

  /// `index` as in `select`, -1 for the highlighted row or the first. Never with marked text, which closes the list.
  func accept(_ index: Int) -> Bool {
    flush()
    if !open || !(index == -1 || rows.indices.contains(index)) { return false }
    return accept(id: index == -1 ? -1 : rows[index].id)
  }

  /// The item with this id, also when a letter took its row away since.
  func accept(id: Int) -> Bool {
    flush()
    if !open { return false }
    depth += 1
    let accepted = core.completions.accept(id)
    depth -= 1
    resync()
    return accepted
  }

  /// `items` and `text` as `cp_completion_answer` reads them. One that nobody waits for changes nothing.
  func answer(_ id: Int, items: [Int32], text: String, incomplete: Bool) {
    if !enabled { return }
    if id == asked { asked = 0 }
    if core.completions.answer(id, items: items, text: text, incomplete: incomplete) { resync() }
  }

  /// Once per frame, after the draw, so a listener finds the caret where it is on the screen.
  func report() {
    let same = state.version == sentVersion
    if stale || (same && !state.open) { return }
    guard let listener = host.listener else { return }
    let found = state.open ? host.place(at: state.start) ?? place : .zero
    // The place sent last, so a letter that comes with a fraction of a point does not move the list.
    let now = Self.isNear(found, place) ? place : found
    if same && now == place { return }
    sentVersion = state.version
    if !state.open && !told { return }
    told = state.open
    place = now
    if !same { rows = state.open ? head() : [] }
    listener(
      CompletionList(
        open: state.open, rows: rows, total: state.count, selected: state.selected, start: state.start, end: state.end,
        place: now, loading: state.loading))
  }

  /// The view is gone or has another document. Nothing reaches the app any more.
  func close() {
    timer?.cancel()
    timer = nil
    waiting = 0
    due = 0
    enabled = false
    stale = false
    typed = false
    last = nil
    state = Self.closed
    sentVersion = Self.closed.version
  }

  // Between two calls of a keyboard the frame syncs, or a letter it selects to delete would close the list.
  private func resync() {
    stale = true
    if last != .edit { flush() }
  }

  private func flags() -> CompletionFlags {
    var flags: CompletionFlags = []
    if onScreen { flags.insert(.onScreen) }
    if host.suspended { flags.insert(.suspended) }
    if drawn && host.strip { flags.insert(.strip) }
    return flags
  }

  private func took(_ next: CompletionState) {
    if next.open && !state.open {
      opening = Opening(start: next.start, end: next.end)
      dismissed = false
    }
    let moved = next.version != state.version
    state = next
    if (drawn && moved) || (next.version != sentVersion && host.listener != nil) { host.changed() }
    let wanted = next.request == asked ? 0 : next.request
    if wanted != waiting {
      timer?.cancel()
      timer = nil
      waiting = wanted
      if wanted != 0 { timer = host.schedule(after: next.requestDelay) { [weak self] in self?.ask(wanted) } }
    }
    // Not after the delay of a newer request, so the app stops its work at once.
    if asked != 0 && next.request != asked {
      asked = 0
      host.dropRequest()
    }
  }

  private func ask(_ id: Int) {
    if last == .edit {
      due = id
      return
    }
    due = 0
    flush()
    if !enabled || waiting != id { return }
    waiting = 0
    timer = nil
    guard let request = core.completions.request(id) else { return }
    asked = id
    let column = request.position.column
    let caret = core.document.positionToOffset(line: request.position.line, column: column)
    host.request(request, textBefore: core.document.text(caret - column, caret))
  }

  private static func isNear(_ a: CGRect, _ b: CGRect) -> Bool {
    abs(a.minX - b.minX) < still && abs(a.minY - b.minY) < still && abs(a.width - b.width) < still
      && abs(a.height - b.height) < still
  }
}

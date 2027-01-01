/// Where the user is in an accepted suggestion with placeholders. `last`: the next move ends it.
struct SnippetEvent: Equatable, Sendable {
  let range: TextRange
  let hasPrevious: Bool
  let last: Bool
}

/// What the chip on the keyboard says.
enum SnippetChip: Sendable {
  case next, done

  /// The chip for a snippet, nil for none. An open strip with a list stands in its place.
  static func of(_ snippet: SnippetState, display: CompletionDisplay, docked: Bool, stripOpen: Bool) -> SnippetChip? {
    if !snippet.active || display == .app || !docked || stripOpen { return nil }
    return snippet.nextIsLast ? .done : .next
  }
}

/// The part of the core that knows the stops.
protocol SnippetSource: AnyObject {
  var state: SnippetState { get }
  var stops: [SnippetStop] { get }
}

extension Snippets: SnippetSource {}

/// What the view knows of the stops of an accepted suggestion, and the app's event for them.
@MainActor
final class SnippetController {
  private static let none = SnippetState(
    active: false, hasPrevious: false, nextIsLast: false, range: TextRange(start: 0, end: 0), version: 0)

  private let source: () -> any SnippetSource
  private let listener: () -> ((SnippetEvent?) -> Void)?

  private var state = SnippetController.none
  private var stale = false
  private var sent: SnippetEvent?
  private var drawn: (version: Int, stops: [SnippetStop])?

  init(source: @escaping () -> any SnippetSource, listener: @escaping () -> ((SnippetEvent?) -> Void)?) {
    self.source = source
    self.listener = listener
  }

  /// The core is asked once after any number of changes, and never before a suggestion went in.
  var current: SnippetState {
    if stale { read() }
    return state
  }

  var active: Bool { current.active }

  /// Read once for each change.
  var stops: [SnippetStop] {
    let now = current
    if !now.active { return [] }
    if let drawn, drawn.version == now.version { return drawn.stops }
    let stops = source().stops
    drawn = (now.version, stops)
    return stops
  }

  /// The text or the caret changed.
  func touch() {
    if state.active { stale = true }
  }

  /// An item went in, and only that starts a snippet.
  func accepted() { read() }

  /// Once per frame, after the draw.
  func report() {
    let now = current
    if !now.active && sent == nil { return }
    guard let listener = listener() else { return }
    let event =
      now.active ? SnippetEvent(range: now.range, hasPrevious: now.hasPrevious, last: now.nextIsLast) : nil
    if event == sent { return }
    sent = event
    listener(event)
  }

  /// Another document. The app hears that the snippet is gone with the next report.
  func reset() {
    state = Self.none
    stale = false
    drawn = nil
  }

  /// The view is gone, and JavaScript tells the app itself.
  func close() {
    reset()
    sent = nil
  }

  private func read() {
    stale = false
    state = source().state
    if !state.active { drawn = nil }
  }
}

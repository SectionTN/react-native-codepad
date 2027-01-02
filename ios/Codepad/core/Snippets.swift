import Foundation

#if canImport(CodepadCore)
  import CodepadCore
#endif

/// Where the stops of an accepted suggestion stand. While `active` is false only `version` says something.
struct SnippetState: Hashable, Sendable {
  let active: Bool
  let hasPrevious: Bool
  /// The next move forward ends the snippet.
  let nextIsLast: Bool
  /// The current stop.
  let range: TextRange
  /// Moves whenever something to draw changes.
  let version: Int
}

struct SnippetStop: Hashable, Sendable {
  let range: TextRange
  let current: Bool
  /// Follows the current one.
  let copy: Bool
  /// The caret goes there at the end.
  let last: Bool
}

/// The stops of an accepted suggestion in one editor, kept in the core. Main thread only.
final class Snippets {
  private let document: Document
  private let edits: Edits

  init(_ document: Document, _ edits: Edits) {
    self.document = document
    self.edits = edits
  }

  var state: SnippetState {
    var s = cp_snippet()
    cp_snippet_state(document.handle, &s)
    return SnippetState(
      active: s.active != 0, hasPrevious: s.has_previous != 0, nextIsLast: s.next_is_last != 0,
      range: TextRange(start: Int(s.start), end: Int(s.end)), version: Int(s.version))
  }

  /// Every stop in the order of the text, one that holds others before them.
  var stops: [SnippetStop] {
    let count = cp_snippet_ranges(document.handle, nil, 0)
    if count == 0 { return [] }
    var ints = [Int32](repeating: 0, count: Int(count))
    cp_snippet_ranges(document.handle, &ints, count)
    var stops: [SnippetStop] = []
    for at in stride(from: 0, to: ints.count, by: 3) {
      let flags = Int(ints[at + 2])
      stops.append(
        SnippetStop(
          range: TextRange(start: Int(ints[at]), end: Int(ints[at + 1])), current: flags & Int(CP_SNIPPET_CURRENT) != 0,
          copy: flags & Int(CP_SNIPPET_COPY) != 0, last: flags & Int(CP_SNIPPET_LAST) != 0))
    }
    return stops
  }

  /// Tab moves forward, Shift+Tab back, once the list passed on the key and the keyboard's word is ended. False when
  /// the key does what it does without a snippet.
  @discardableResult
  func move(forward: Bool) -> Bool {
    edits.run { cp_snippet_move(document.handle, forward ? 1 : 0) } != 0
  }

  /// The text and the selection stay.
  func end() {
    edits.run { cp_snippet_end(document.handle) }
  }
}

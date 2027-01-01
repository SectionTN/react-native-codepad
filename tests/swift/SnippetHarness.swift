import Foundation
import XCTest

@testable import Codepad

/// An editor in a snippet with its keyboard session, wired as the view does it.
@MainActor
final class SnippetHarness {
  let core: EditorCore
  let session: MarkedTextSession

  /// What the app hears.
  private(set) var changes: [Change] = []
  private(set) var texts: [String] = []

  /// How often the keyboard hears of a change that hit its marked text.
  private(set) var hits = 0

  init(_ snippet: String) {
    let core = EditorCore()
    core.settings = EditorSettings(autoIndent: false, autoCloseBrackets: false)
    core.accept(snippet)
    let session = MarkedTextSession(core: core)
    self.core = core
    self.session = session
    core.onChange = { [unowned self] change, _ in
      MainActor.assumeIsolated {
        if !session.applying && session.onExternalChange(change) { hits += 1 }
        changes.append(change)
      }
    }
    core.onEdit = { [unowned self] changedText in
      MainActor.assumeIsolated { if changedText { texts.append(core.document.text()) } }
    }
  }

  var text: String { core.document.text() }

  /// The caret, -1 with a selection.
  var caret: Int { core.selection.isEmpty ? core.selection.head : -1 }

  var marked: String? { session.marked.map { core.document.text($0.start, $0.end) } }

  func forget() {
    changes = []
    texts = []
  }

  func put(at offset: Int) { core.setSelection(anchor: offset, head: offset) }

  /// Selects the `n`th place of `text`.
  func select(_ text: String, _ n: Int = 1) {
    let found = core.document.text().ranges(of: text)
    XCTAssertGreaterThanOrEqual(found.count, n, "no \(text)")
    let start = found[n - 1].lowerBound.utf16Offset(in: core.document.text())
    core.setSelection(anchor: start, head: start + text.utf16.count)
  }

  /// Marks `text` as a keyboard that composes does, with the caret behind it.
  func mark(_ text: String) {
    session.setMarkedText(text, selectedRange: NSRange(location: text.utf16.count, length: 0))
  }

  /// The `count` units in front of the caret, which is what a keyboard reads there.
  func before(_ count: Int) -> String { core.document.text(caret - count, caret) }

  /// The text the app has when it makes each change it heard of in `from`.
  func rebuilt(_ from: String) -> String {
    var units = Array(from.utf16)
    for change in changes {
      let old = String(decoding: units[change.start..<change.end], as: UTF16.self)
      XCTAssertEqual(old, change.removed, "a change that does not fit")
      units.replaceSubrange(change.start..<change.end, with: Array(change.inserted.utf16))
    }
    return String(decoding: units, as: UTF16.self)
  }
}

import Foundation

/// The composition half of UITextInput over the core: the marked range and the edits that grow, commit or
/// drop it. Pure, so recorded keyboard sessions replay under swift test.
final class MarkedTextSession {
  private let core: EditorCore
  private let inSnippet: () -> Bool
  private(set) var marked: TextRange?

  /// True while a session call mutates the core, so the view can tell keyboard edits from external ones.
  private(set) var applying = false

  /// The selection the keyboard set last, with the history's dirty flag from before it, cleared by any other
  /// call; the keyboard's select-then-delete pattern needs both.
  private var keyboardSelection: (selection: Selection, historyDirty: Bool)?
  private var groupOpen = false
  private var doc: Document { core.document }

  // What came with the keyboard's own edits, such as the copies of a linked stop.
  private var unheard = UnheardChanges()
  // While a group ends outside of a session call, whose copies come through onExternalChange too.
  private var ending = false

  private var lost = false
  private var moved = false

  init(core: EditorCore, inSnippet: (() -> Bool)? = nil) {
    self.core = core
    self.inSnippet = inSnippet ?? { core.snippets.state.active }
  }

  /// Replaces the marked text, or the selection when nothing is marked. `selectedRange` is relative to the
  /// marked text, as UIKit passes it.
  func setMarkedText(_ text: String, selectedRange: NSRange) {
    mutate {
      let region = marked ?? core.selection.range
      beginComposition()
      let came = replaceRegion(region, text)
      marked = text.isEmpty ? nil : TextRange(start: region.start, end: region.start + text.utf16.count)
      follow(came)
      let start = UnheardChanges(came).offset(region.start)
      let end = start + text.utf16.count
      let location = selectedRange.location == NSNotFound ? text.utf16.count : selectedRange.location
      let a = clamp(start + location, start, end)
      let b = clamp(a + max(0, selectedRange.length), start, end)
      select(a, b)
      // With the caret in its place, so that the copies in front take it along.
      if marked == nil { closeGroup() }
    }
  }

  func unmarkText() {
    mutate { endComposition() }
  }

  /// A commit. During a composition it replaces the marked text and ends it; otherwise single scalars take the
  /// typing path (auto close applies) and longer strings are one insert.
  func insertText(_ text: String) {
    mutate {
      if let region = marked {
        marked = nil
        put(text, over: region)
        closeGroup()
        return
      }
      if text.isEmpty && core.selection.isEmpty { return }
      let typed = text.unicodeScalars.count == 1
      follow(edit(letter: typed) { if typed { core.typeText(text) } else { core.insertText(text, origin: .input) } })
    }
  }

  /// Backspace inside the marked text shrinks it; anywhere else it ends the composition and deletes as usual.
  /// The keyboard deletes by selecting the previous grapheme first, which stands for a caret backspace.
  func deleteBackward() {
    mutate {
      let sel = core.selection
      if let m = marked, sel.isEmpty, sel.head > m.start, sel.head <= m.end {
        let from = TextMovement.prevGrapheme(doc, sel.head)
        if inSnippet() { beginComposition() }
        let came = edit { core.inputReplace(from, sel.head, "", typing: sel.head - from == 1) }
        let end = m.end - (sel.head - from)
        marked = end > m.start ? TextRange(start: m.start, end: end) : nil
        follow(came)
        if marked == nil { closeGroup() }
        return
      }
      let byKeyboard = !sel.isEmpty && sel == keyboardSelection?.selection
      let selected = byKeyboard && sel.min == TextMovement.prevGrapheme(doc, sel.max) ? keyboardSelection : nil
      endComposition()
      if let selected {
        // The copies of the word that just ended took the selection along.
        let caret = core.selection.max
        select(caret, caret)
        core.history.selectionDirty = selected.historyDirty
      }
      follow(edit { core.backspace() })
    }
  }

  /// The suggestion rewrite: end composing, swap an absolute range through the smallest edit, caret after it.
  func replace(_ range: TextRange, with text: String) {
    mutate {
      let waited = endComposition()
      let a = clamp(waited.moved(range.start), 0, doc.length)
      let b = clamp(waited.moved(range.end), 0, doc.length)
      put(text, over: TextRange(start: min(a, b), end: max(a, b)))
    }
  }

  /// A selection the keyboard sets. One outside the marked text ends the composition.
  func setSelection(_ selection: Selection) {
    let historyDirty = core.history.selectionDirty
    mutate {
      var waited: [Change] = []
      if let m = marked, selection.min < m.start || selection.max > m.end { waited = endComposition() }
      select(waited.moved(selection.anchor), waited.moved(selection.head))
    }
    keyboardSelection = (core.selection, historyDirty)
  }

  /// A change the session did not make. Returns true when it hit the marked text, which the view answers by
  /// telling the keyboard the text changed.
  func onExternalChange(_ change: Change) -> Bool {
    // Later edits of the keyboard count from the text with this one.
    if !ending && !unheard.isEmpty, let made = core.made { unheard.add(made) }
    if marked == nil { return false }
    let hit = moveMarked(change)
    closeGroup()
    return hit
  }

  /// Ends the undo step of the marked text, which stays. Returns the copies of a linked stop that waited for it, since an
  /// offset from before them is another one after them.
  func endStep() -> [Change] { closeGroup() }

  func reset() {
    marked = nil
    keyboardSelection = nil
    closeGroup()
    unheard.clear()
  }

  // What the keyboard knows

  /// What a position made now carries along.
  var stamp: Int { unheard.stamp }

  /// Where an offset is that the keyboard counts from a position made at `stamp` and from its own edits since.
  func now(_ offset: Int, since stamp: Int) -> Int { unheard.offset(offset, since: stamp) }

  /// True once after a copy hit the marked text, which the keyboard would go on with.
  func takeLost() -> Bool {
    defer { lost = false }
    return lost
  }

  /// True once after a word whose end moved the text in front of the caret. Never for a plain letter or Backspace, since a
  /// keyboard that hears of a change then begins another Korean syllable.
  func takeMoved() -> Bool {
    defer { moved = false }
    return moved
  }

  private func follow(_ changes: [SidedChange]) {
    for made in changes where moveMarked(made.change) { lost = true }
  }

  // Moves the marked text along with a change beside it. True when the change hit it, and it is none any more.
  private func moveMarked(_ change: Change) -> Bool {
    guard let m = marked else { return false }
    let inside = change.start > m.start && change.start < m.end
    let overlaps = change.start < m.end && change.end > m.start
    if inside || overlaps {
      marked = nil
      return true
    }
    if change.start <= m.start { marked = TextRange(start: m.start + change.delta, end: m.end + change.delta) }
    return false
  }

  // Edits

  // One edit of the keyboard. Returns what came with it.
  private func edit(letter: Bool = false, _ block: () -> Void) -> [SidedChange] {
    let linked = inSnippet()
    let selected = letter && !core.selection.isEmpty
    let changes = core.changes(during: block)
    // A pair around a selection makes two changes of its own, and without a snippet each one is.
    let pair = selected && changes.first?.change.removed.isEmpty == true
    let own = !linked ? changes.count : pair ? 2 : 1
    for made in changes.prefix(own) { unheard.typed(made.change) }
    for made in changes.dropFirst(own) { unheard.add(made) }
    return Array(changes.dropFirst(linked ? own : 1))
  }

  // A caret that leaves its stop writes the copies that still wait.
  private func select(_ anchor: Int, _ head: Int) {
    let waited = core.changes { core.setSelection(anchor: anchor, head: head) }
    for made in waited { unheard.add(made) }
    follow(waited)
  }

  // The caret goes behind the text.
  private func put(_ text: String, over region: TextRange) {
    let came = replaceRegion(region, text)
    if came.contains(where: \.beforeCaret) { moved = true }
    let caret = UnheardChanges(came).offset(region.start + text.utf16.count)
    select(caret, caret)
  }

  /// Replaces `region` with `text` through the smallest edit, so growing a composition by one char is a one
  /// char insert. The edit never starts or ends inside a surrogate pair. Returns what came with it.
  private func replaceRegion(_ region: TextRange, _ text: String) -> [SidedChange] {
    let old = Array(doc.text(region.start, region.end).utf16)
    let new = Array(text.utf16)
    let shortest = min(old.count, new.count)
    var prefix = 0
    while prefix < shortest && old[prefix] == new[prefix] { prefix += 1 }
    if prefix >= 1 && prefix < new.count && UTF16.isLeadSurrogate(new[prefix - 1]) { prefix -= 1 }
    var suffix = 0
    while suffix < shortest - prefix && old[old.count - 1 - suffix] == new[new.count - 1 - suffix] { suffix += 1 }
    if suffix >= 1 && suffix < new.count - prefix && UTF16.isTrailSurrogate(new[new.count - suffix]) { suffix -= 1 }
    if prefix == old.count && prefix == new.count { return [] }
    if prefix + suffix == shortest && inSnippet() {
      prefix = atCaret(old, new, prefix, core.selection.head - region.start)
      suffix = shortest - prefix
    }
    let inserted = String(decoding: new[prefix..<(new.count - suffix)], as: UTF16.self)
    return edit { core.inputReplace(region.start + prefix, region.end - suffix, inserted) }
  }

  // Beside a letter like it, a typed or deleted one fits in two places. The one that ends at the caret counts.
  private func atCaret(_ old: [UInt16], _ new: [UInt16], _ prefix: Int, _ caret: Int) -> Int {
    let grows = new.count > old.count
    let longer = grows ? new : old
    let length = abs(new.count - old.count)
    let start = grows ? caret : caret - length
    if start < 0 || start >= prefix { return prefix }
    for i in start..<prefix where longer[i] != longer[i + length] { return prefix }
    return start
  }

  private func beginComposition() {
    if groupOpen { return }
    groupOpen = true
    core.history.beginGroup()
  }

  @discardableResult
  private func endComposition() -> [Change] {
    marked = nil
    return closeGroup()
  }

  @discardableResult
  private func closeGroup() -> [Change] {
    if !groupOpen { return [] }
    groupOpen = false
    ending = true
    let waited = core.changes { core.history.endGroup() }
    ending = false
    for made in waited { unheard.add(made) }
    // Outside of a call of the keyboard the view hands them on, which moves the marked text.
    if applying && !waited.isEmpty {
      follow(waited)
      moved = true
    }
    return waited.map(\.change)
  }

  private func clamp(_ v: Int, _ lo: Int, _ hi: Int) -> Int {
    max(lo, min(v, hi))
  }

  private func mutate(_ block: () -> Void) {
    applying = true
    defer {
      applying = false
      keyboardSelection = nil
    }
    core.edit(block)
  }
}

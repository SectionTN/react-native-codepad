/// What the editor changed without the keyboard knowing, in the text as the keyboard has it, to find the places it names.
/// A place carries the `stamp` of when the keyboard got it, and only what came later moves it.
struct UnheardChanges {
  /// Made one after the other, the first in the text the keyboard knows, they give the editor's text.
  private struct Hidden {
    var start: Int
    var removed: Int
    var inserted: Int
    let beforeCaret: Bool

    var end: Int { start + removed }
    var newEnd: Int { start + inserted }
    var delta: Int { inserted - removed }

    init(_ made: SidedChange) {
      let move = made.change.move
      start = move.start
      removed = move.end - move.start
      inserted = move.newEnd - move.start
      beforeCaret = made.beforeCaret
    }
  }

  /// Enough for the calls a keyboard makes with one place, also with a hundred copies for each letter.
  static let most = 1024

  private var all: [Hidden]
  private var dropped = 0

  init(_ made: [SidedChange] = []) {
    all = made.map(Hidden.init)
  }

  var isEmpty: Bool { all.isEmpty }
  var count: Int { all.count }

  /// What a place the keyboard gets now carries along.
  var stamp: Int { dropped + all.count }

  mutating func clear() {
    dropped += all.count
    all = []
  }

  mutating func add(_ made: SidedChange) {
    if all.count == Self.most {
      all.removeFirst(Self.most / 2)
      dropped += Self.most / 2
    }
    all.append(Hidden(made))
  }

  /// Where a place of the keyboard's text is in the editor's.
  func offset(_ heard: Int, since stamp: Int = 0) -> Int {
    if stamp >= self.stamp { return heard }
    return all.suffix(from: max(0, stamp - dropped)).reduce(heard) { at, hidden in
      if at >= hidden.end && (at > hidden.start || hidden.beforeCaret) { return at + hidden.delta }
      return at > hidden.start ? min(at, hidden.newEnd) : at
    }
  }

  /// The keyboard's own change of the editor's text, which its text gets too, so what is behind it moves in both.
  mutating func typed(_ change: Change) {
    if all.isEmpty { return }
    var start = change.start
    var end = change.end
    let added = change.newEnd - change.start
    for i in all.indices.reversed() {
      let hidden = all[i]
      if start >= hidden.newEnd && (end > hidden.start || hidden.beforeCaret) {
        start -= hidden.delta
        end -= hidden.delta
      } else if end <= hidden.start {
        all[i].start += added - (end - start)
      } else {
        // It took a part of that change along, and what is left of both counts as one.
        let from = min(start, hidden.start)
        let knownEnd = end >= hidden.newEnd ? end - hidden.delta : hidden.end
        all[i].inserted = max(end, hidden.newEnd) - from - (end - start) + added
        all[i].removed = added
        all[i].start = from
        start = from
        end = knownEnd
      }
    }
  }
}

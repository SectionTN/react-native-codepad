import Foundation

/// The spans the edited lines had, moved along with each edit and painted until a parse lands.
final class KeptSpans {
  /// The most lines with edits before one frame that keep their colors.
  static let most = 512

  /// The most spans one line moves before a parse. Thousands of edits in a line with thousands of spans would hold the
  /// main thread for longer than the parse, so that line waits for it without colors.
  static let mostWork = 400_000

  private struct Line {
    let spans: [Int]
    /// The spans that were moved for it so far.
    let work: Int
  }

  // More units than a line can have.
  private static let restOfLine = 1 << 30

  private let lines = LayoutCache<Line>(capacity: KeptSpans.most)

  var size: Int { lines.size }

  subscript(line: Int) -> [Int]? { lines[line]?.spans }

  /// Only lines with colors, so an editor that shows none keeps nothing.
  func keep(_ line: Int, _ spans: [Int]?, work: Int = 0) {
    if let spans, !spans.isEmpty, work <= Self.mostWork {
      lines.put(line, Line(spans: spans, work: work))
    } else {
      lines.remove(line)
    }
  }

  func clear() { lines.clear() }

  /// `change` began at `column` of `line`. `laidOut` gives the spans of a line that still has its layout.
  func edited(_ line: Int, _ column: Int, _ change: Change, _ laidOut: (_ line: Int) -> [Int]?) {
    let removed = Self.measure(change.removed)
    let inserted = Self.measure(change.inserted)
    let head = laidOut(line) ?? self[line]
    var work = (lines[line]?.work ?? 0) + (head?.count ?? 0) / 3
    if removed.breaks == 0 && inserted.breaks == 0 {
      let spans = head.map { shiftSpans($0, start: column, removed: removed.units, inserted: inserted.units) }
      return keep(line, spans, work: work)
    }
    // What stands in front of the change and behind it, where the lines it is on begin and end now.
    let tail = removed.breaks == 0 ? head : laidOut(line + removed.breaks) ?? self[line + removed.breaks]
    work += (tail?.count ?? 0) / 3
    let from = removed.breaks == 0 ? column + removed.units : removed.last
    let to = inserted.breaks == 0 ? column + inserted.units : inserted.last
    let before = head.map { shiftSpans($0, start: column, removed: Self.restOfLine, inserted: 0) } ?? []
    let behind = tail.map { shiftSpans($0, start: 0, removed: from, inserted: to) } ?? []
    lines.shift(first: line, oldCount: removed.breaks + 1, newCount: inserted.breaks + 1)
    if inserted.breaks == 0 { return keep(line, before + behind, work: work) }
    keep(line, before, work: work)
    keep(line + inserted.breaks, behind, work: work)
  }

  // The units of a text, its line breaks, and the units behind the last of them.
  private static func measure(_ text: String) -> (units: Int, breaks: Int, last: Int) {
    var units = 0
    var breaks = 0
    var last = 0
    for unit in text.utf16 {
      units += 1
      last += 1
      if unit == 10 {
        breaks += 1
        last = 0
      }
    }
    return (units, breaks, last)
  }
}

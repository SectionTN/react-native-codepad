import CoreGraphics

/// The sizes of the suggestion list in points. An open list keeps them unless the editor's font changes.
struct SuggestionStyle: Equatable {
  private static let minLabel: CGFloat = 12

  // Times the text size of the system, up to twice.
  private static let maxLabel: CGFloat = 20
  private static let maxTextScale: CGFloat = 2
  private static let labelLine: CGFloat = 1.4
  private static let rowSpace: CGFloat = 8
  private static let chipSpace: CGFloat = 4
  private static let stripSpace: CGFloat = 10
  private static let row: CGFloat = 28
  private static let chip: CGFloat = 32

  // A row a finger can hit.
  private static let touchRow: CGFloat = 40

  let labelSize: CGFloat
  /// Of the detail and of the letter in the badge.
  let smallSize: CGFloat
  /// The side of the badge's square.
  let badge: CGFloat
  let rowHeight: CGFloat
  let chipHeight: CGFloat
  /// The strip with the line on top and the space around its chips.
  let stripHeight: CGFloat

  init(fontSize: CGFloat, textScale: CGFloat, touch: Bool) {
    let most = max(Self.minLabel, Self.maxLabel * min(textScale, Self.maxTextScale))
    let label = min(max(fontSize, Self.minLabel), most)
    let line = (label * Self.labelLine).rounded()
    labelSize = label
    smallSize = label - 2
    badge = max(20, label.rounded() + 6)
    rowHeight = max(touch ? Self.touchRow : Self.row, line + Self.rowSpace)
    chipHeight = max(Self.chip, line + Self.chipSpace)
    stripHeight = chipHeight + Self.stripSpace
  }
}

enum SuggestionText {
  private static let joiner: Unicode.Scalar = "\u{200D}"
  private static let flags: ClosedRange<Unicode.Scalar> = "\u{1F1E6}"..."\u{1F1FF}"
  private static let skinTones: ClosedRange<Unicode.Scalar> = "\u{1F3FB}"..."\u{1F3FF}"

  /// What a screen reader says for a row.
  static func name(_ row: CompletionRow, _ labels: CompletionLabels) -> String {
    [row.label, labels.kind(row.kind), row.detail].filter { !$0.isEmpty }.joined(separator: ", ")
  }

  /// The runs of `label` to draw as matched. `matched` holds UTF-16 offsets, and a run never ends inside a letter.
  static func matchedRuns(_ label: String, _ matched: [Int]) -> [TextRange] {
    if matched.isEmpty { return [] }
    let hits = Set(matched)
    let scalars = Array(label.unicodeScalars)
    var runs: [TextRange] = []
    var at = 0
    var start = 0
    while at < scalars.count {
      let next = letterEnd(scalars, at)
      let end = scalars[at..<next].reduce(start) { $0 + UTF16.width($1) }
      if (start..<end).contains(where: hits.contains) {
        let joins = runs.last?.end == start
        let first = joins ? runs.removeLast().start : start
        runs.append(TextRange(start: first, end: end))
      }
      at = next
      start = end
    }
    return runs
  }

  // What a person reads as one letter: a character with its marks, an emoji made of several, a flag. Swift's Character
  // also takes a joiner with nothing behind it, which the other platforms do not.
  private static func letterEnd(_ scalars: [Unicode.Scalar], _ start: Int) -> Int {
    let first = scalars[start]
    var end = start + 1
    if flags.contains(first) && end < scalars.count && flags.contains(scalars[end]) { return end + 1 }
    while end < scalars.count {
      let point = scalars[end]
      if isMark(point) {
        end += 1
      } else if isMark(first) {
        return end
      } else if skinTones.contains(point) {
        end += 1
      } else if point == joiner && end + 1 < scalars.count && !isMark(scalars[end + 1]) {
        end += 2
      } else {
        return end
      }
    }
    return end
  }

  private static func isMark(_ point: Unicode.Scalar) -> Bool {
    switch point.properties.generalCategory {
    case .nonspacingMark, .enclosingMark, .spacingMark: return true
    default: return false
    }
  }
}

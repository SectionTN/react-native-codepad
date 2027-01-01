import CoreGraphics

/// The part of the window a list can use, in points. It can be empty, which a CGRect would turn around.
struct SuggestionArea: Equatable {
  var left: CGFloat
  var top: CGFloat
  var right: CGFloat
  var bottom: CGFloat
}

/// The arithmetic of the list's views, kept pure so swift test covers it.
enum SuggestionLayout {
  /// `safe` is the window of this height without its safe areas. `offset` is the app's bar at the bottom.
  static func freeArea(safe: SuggestionArea, height: CGFloat, keyboard: Keyboard, offset: CGFloat) -> SuggestionArea {
    var area = safe
    area.bottom = min(safe.bottom, height - keyboard.now) - offset
    return area
  }

  /// How much of the strip still shows while a keyboard that took `from` leaves with it, 1 for all of it.
  static func shareLeft(_ keyboard: Keyboard, bar: CGFloat, from: CGFloat) -> CGFloat {
    from <= bar ? 0 : min(max((keyboard.now - bar) / (from - bar), 0), 1)
  }

  /// The scroll nearest to `at` that shows `row` with one more on each side, so that the one that fades is another.
  static func scrollToRow(
    at: CGFloat, row: Int, from: Int, rows: Int, rowHeight: CGFloat, height: CGFloat
  ) -> CGFloat {
    let more = height >= 2 * rowHeight ? rowHeight : 0
    let highest = max(0, CGFloat(row) * rowHeight - more)
    let lowest = CGFloat(row + 1) * rowHeight + more - height
    // Where both do not fit, the side the highlight moves to counts.
    let to = row >= from ? max(min(at, highest), lowest) : min(max(at, lowest), highest)
    return max(0, min(to, CGFloat(rows) * rowHeight - height))
  }

  /// The highlight glides to a row it can see from where it stands. Around the ends it jumps.
  static func glides(from: Int, to: Int, count: Int) -> Bool {
    from >= 0 && !(count > 2 && abs(to - from) == count - 1)
  }

  /// How far an edge fades that has `hidden` points of the list behind it, 0 for not at all. `highlight` is how far the
  /// highlighted row starts from the edge, and that row never fades.
  static func fade(hidden: CGFloat, length: CGFloat, highlight: CGFloat?) -> CGFloat {
    if let highlight, highlight < length { return 0 }
    return min(max(hidden, 0), length)
  }
}

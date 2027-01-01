import CoreGraphics

/// The colors of a stop's box, 0 for a part it has not. An empty one is all line, so that it can be seen.
enum StopLook {
  // How much of the theme's foreground a box and the line around it have.
  private static let fill = 0.09
  private static let line = 0.35

  static func fill(_ stop: SnippetStop, _ foreground: UInt32) -> UInt32 {
    stop.last || stop.range.isEmpty ? 0 : share(foreground, fill)
  }

  static func line(_ stop: SnippetStop, _ foreground: UInt32) -> UInt32 {
    stop.current || stop.copy || stop.last || stop.range.isEmpty ? share(foreground, line) : 0
  }

  private static func share(_ color: UInt32, _ part: Double) -> UInt32 {
    let alpha = (Double(color >> 24) * part).rounded()
    return UInt32(alpha) << 24 | color & 0xFF_FFFF
  }
}

/// The box of a stop on one row. Its line is 1 wide and inside of `rect`.
struct StopBox: Equatable {
  let rect: CGRect
  let fill: UInt32
  let line: UInt32
  /// How many stops hold this one, since a box in a box lies over it.
  let depth: Int
}

/// The boxes behind the stops of a snippet, one on each row of a wrapped one.
enum StopBoxes {
  static let round: CGFloat = 3
  static let lineWidth: CGFloat = 1

  // A little larger than the letters, so that a selection leaves the line around it in view.
  private static let outside: CGFloat = 1

  /// Calls `out` with the boxes of the stops that meet `window`, on whole pixels of `scale`. No box goes past `rowEnd`,
  /// where a space at the end of a wrapped row hangs over.
  static func forEach(
    _ stops: [SnippetStop], _ g: RowGeometry, _ m: RowMetrics, firstLine: Int, window: TextRange, rowEnd: CGFloat,
    scale: CGFloat, foreground: UInt32, _ out: (StopBox) -> Void
  ) {
    let top = max(0, CGFloat(m.textTop) - outside)
    let bottom = min(CGFloat(m.rowHeight), CGFloat(m.textTop + m.fontHeight) + outside)
    func pixels(_ x: CGFloat) -> CGFloat { (x * scale).rounded() / scale }
    func rect(_ left: CGFloat, _ rowTop: CGFloat, _ right: CGFloat) -> CGRect {
      let x = pixels(left) - outside
      return CGRect(x: x, y: rowTop + top, width: pixels(right) + outside - x, height: bottom - top)
    }
    // The ends of the stops around the next one.
    var around: [Int] = []
    for stop in stops {
      let range = stop.range
      while let end = around.last, end <= range.start { around.removeLast() }
      let depth = around.count
      if !range.isEmpty { around.append(range.end) }
      if range.end < window.start || range.start > window.end { continue }
      let fill = StopLook.fill(stop, foreground)
      let line = StopLook.line(stop, foreground)
      if range.isEmpty {
        let at = g.lineAt(range.start)
        let column = range.start - g.lineStart(at)
        let lineTop = g.lineTop(at)
        if lineTop >= g.viewHeight || g.rowCount(at) == 0 { continue }
        g.rowSpans(line: at, from: column, to: column) { row, left, _ in
          let x = g.originX + left
          out(StopBox(rect: rect(x, CGFloat(lineTop + row * g.rowHeight), x), fill: line, line: 0, depth: depth))
        }
        continue
      }
      RangeRects.forEach(g, start: range.start, end: range.end, firstLine: firstLine, padNewline: false) {
        left, rowTop, right, _ in
        out(StopBox(rect: rect(left, rowTop, min(right, rowEnd)), fill: fill, line: line, depth: depth))
      }
    }
  }
}

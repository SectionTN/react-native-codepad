import CodepadCore
import XCTest

@testable import Codepad

final class CompletionBoxTests: XCTestCase {
  private struct SplitMix: RandomNumberGenerator {
    var state: UInt64
    mutating func next() -> UInt64 {
      state &+= 0x9E37_79B9_7F4A_7C15
      var z = state
      z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
      z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
      return z ^ (z >> 31)
    }
  }

  private let lengths: [WritableKeyPath<CompletionSpace, Double>] = [
    \.wordX, \.lineTop, \.lineBottom, \.left, \.top, \.right, \.bottom, \.rowHeight, \.width, \.labelInset, \.lastWidth,
  ]
  private static let ends = [-2_147_483_648, -1, 0, 0.001, 1, 2_147_483_647, 1e12, -1e12]
  // What a sum of lengths may be off by, more than the room a row may lack.
  private static let near = 0.002

  // Whole points, the pixels of an iPhone and of an Android phone, and a zoomed page.
  private func length(_ from: Double, _ to: Double, _ random: inout SplitMix) -> Double {
    let density = [1, 3, 2.625, 1.1].randomElement(using: &random)!
    return Double(Int.random(in: Int(from * density)...Int(to * density), using: &random)) / density
  }

  // A phone, a tablet or a browser window, with the line anywhere in it or a little outside.
  private func screen(_ random: inout SplitMix) -> CompletionSpace {
    let left = length(-300, 700, &random)
    let top = length(-300, 300, &random)
    let right = left + length(0, 1400, &random)
    let bottom = top + length(0, 1000, &random)
    let lineTop = length(top - 60, bottom + 60, &random)
    return CompletionSpace(
      wordX: length(left - 200, right + 200, &random), lineTop: lineTop,
      lineBottom: lineTop + length(0, 60, &random), left: left, top: top, right: right, bottom: bottom,
      rowHeight: [28, 40, 56, 30.8].randomElement(using: &random)!, width: length(0, 600, &random),
      labelInset: length(0, 60, &random), rows: Int.random(in: 0...12, using: &random),
      side: [.unplaced, .unplaced, .below, .above].randomElement(using: &random)!)
  }

  // Some numbers that no screen has.
  private func spoil(_ space: inout CompletionSpace, _ random: inout SplitMix) {
    for _ in 0..<Int.random(in: 1...4, using: &random) {
      let any = Double.random(in: -3e9...3e9, using: &random)
      let odd = Bool.random(using: &random) ? Self.ends.randomElement(using: &random)! : any
      space[keyPath: lengths.randomElement(using: &random)!] = odd
    }
    if Bool.random(using: &random) { space.rows = [Int.min, -1, Int.max].randomElement(using: &random)! }
  }

  // What is wrong with the place of a popup, nil when nothing is.
  private func fault(_ space: CompletionSpace, _ box: CompletionBox) -> String? {
    let near = Self.near
    if space.side != .unplaced && box.side != space.side { return "changed sides" }
    let lineTop = min(space.lineTop, space.lineBottom)
    let lineBottom = max(space.lineTop, space.lineBottom)
    let (left, right) = (space.left + 8, space.right - 8)
    let row = space.rowHeight
    let usable = right > left && row > 0 && space.rows > 0

    if box.height == 0 {
      let none = CompletionBox(x: 0, y: 0, width: 0, height: 0, side: space.side, rows: 0)
      if box != none { return "a place without a height" }
      let (below, above) = rooms(space, 0)
      let room = [CompletionSide.below: below, .above: above][space.side] ?? max(below, above)
      return usable && room > row + near ? "no list where a row fits" : nil
    }
    // The 8 at the top and bottom are given up only for a row that does not fit with them.
    func room(_ margin: Double) -> Double {
      let (below, above) = rooms(space, margin)
      return box.side == .below ? below : above
    }
    var margin = room(8) > row - near ? 8.0 : 0
    let end = box.y + box.height
    if room(8) < row + near && (box.y < space.top + 8 - near || end > space.bottom - 8 + near) { margin = 0 }
    let (top, bottom) = (space.top + margin, space.bottom - margin)
    if !usable || room(margin) < row - near { return "a list without room" }
    if box.x < left - near || box.x + box.width > right + near { return "too close to a side" }
    if box.y < top - near || end > bottom + near { return "too close to the top or bottom" }
    if box.y < lineBottom + 4 - near && end > lineTop - 4 + near { return "over the line or too close to it" }
    // Only the edge of the free area can keep it further away than 4, and then it is at that edge.
    let away = box.side == .below ? box.y - lineBottom : lineTop - end
    let atEdge = abs(box.side == .below ? box.y - top : end - bottom) < near
    if abs(away - 4) > near && !(away > 4 && atEdge) { return "\(away) from the line" }

    let rows = Double(box.rows)
    let share = (space.bottom - space.top) * 2 / 5
    if abs(box.height - rows * row) > near { return "\(rows) rows are not the height" }
    if rows > min(Double(space.rows), 8) || (rows > 2 && box.height > share + near) { return "too many rows" }
    let more = box.height + row + near
    if rows < min(Double(space.rows), 8) && more < room(margin) && (rows < 2 || more < share) {
      return "one more row fits"
    }
    if let fault = widthFault(space, box, left, right) { return fault }
    return space.side == .unplaced ? wrongSide(space, box.side) : nil
  }

  // The height that is free below and above the line, with a margin at the top and bottom.
  private func rooms(_ space: CompletionSpace, _ margin: Double) -> (below: Double, above: Double) {
    let (top, bottom) = (space.top + margin, space.bottom - margin)
    let below = bottom - max(max(space.lineTop, space.lineBottom) + 4, top)
    let above = min(min(space.lineTop, space.lineBottom) - 4, bottom) - top
    return (below, above)
  }

  private func widthFault(_ space: CompletionSpace, _ box: CompletionBox, _ left: Double, _ right: Double)
    -> String?
  {
    let near = Self.near
    let wanted = min(max(180, min(420, space.width)), right - left)
    let least = space.lastWidth > 0 ? min(space.lastWidth, 420, right - left) : wanted
    let off = box.x - (space.wordX - space.labelInset)
    let atRight = abs(box.x + box.width - right) < near
    if abs(off) > near && !(off > 0 && abs(box.x - left) < near) && !(off < 0 && atRight) { return "away from the word" }
    if box.width < least - near { return "narrower than before" }
    if box.width > max(least, wanted) + near { return "wider than the rows want" }
    if box.width < wanted - near && !atRight { return "narrower than the rows want, with room at the right" }
    return off < -near && box.width > least + near ? "moved off the word to get wider" : nil
  }

  // Told from the rows that fit, never from the rows there are.
  private func wrongSide(_ space: CompletionSpace, _ side: CompletionSide) -> String? {
    let (tidy, all) = (rooms(space, 8), rooms(space, 0))
    let share = (space.bottom - space.top) * 2 / 5
    let fits: [Double] = [tidy.below, tidy.above, all.below, all.above, share].map { $0 / space.rowHeight }
    // Rows that fit to the last bit can count either way.
    if fits.contains(where: { abs($0 - $0.rounded()) * space.rowHeight < Self.near }) { return nil }
    let whole: [Double] = fits.map { $0.rounded(.down) }
    let (below, above) = max(whole[0], whole[1]) > 0 ? (whole[0], whole[1]) : (whole[2], whole[3])
    let enough = below >= min(4, max(2, whole[4])) || below >= above
    return side == (enough ? .below : .above) ? nil : "on the wrong side"
  }

  private func after(_ box: CompletionBox, _ space: CompletionSpace) -> CompletionSpace {
    var next = space
    next.side = box.side
    next.lastWidth = box.width
    return next
  }

  private func isNear(_ a: CompletionBox, _ b: CompletionBox) -> Bool {
    a.side == b.side && a.rows == b.rows
      && zip([a.x, a.y, a.width, a.height], [b.x, b.y, b.width, b.height]).allSatisfy { abs($0 - $1) < Self.near }
  }

  // Lists that open, get other rows, scroll with their word and lose or win room, against the rules one by one.
  func testAPopupStaysInTheFreeAreaAndAtItsWord() {
    var random = SplitMix(state: 26)
    var seen: [CompletionSide: Int] = [:]
    for i in 0..<30_000 {
      var space = screen(&random)
      if i % 4 == 0 { spoil(&space, &random) }
      var box = CompletionBox.fit(space)
      if let fault = fault(space, box) { return XCTFail("\(fault): \(space) gave \(box)") }

      var other = space
      other.rows = Int.random(in: 1...20, using: &random)
      let sibling = CompletionBox.fit(other)
      if space.rows > 0 && sibling.side != box.side { return XCTFail("the rows chose the side: \(space), \(other)") }

      for _ in 0..<5 where box.height > 0 {
        seen[box.side, default: 0] += 1
        let still = after(box, space)
        let again = CompletionBox.fit(still)
        if !isNear(again, box) { return XCTFail("moved with nothing changed: \(still) gave \(again), not \(box)") }

        // Another letter, which brings other rows and other labels.
        var typed = still
        typed.rows = Int.random(in: 1...12, using: &random)
        typed.width = length(0, 600, &random)
        let next = CompletionBox.fit(typed)
        if let fault = fault(typed, next) { return XCTFail("\(fault): \(typed) gave \(next)") }
        let atLine = next.y - box.y + (box.side == .below ? 0 : next.height - box.height)
        if abs(next.x - box.x) > Self.near || abs(atLine) > Self.near || next.width < box.width - Self.near {
          return XCTFail("a letter moved it: \(typed) gave \(next), not \(box)")
        }

        // The word scrolls, or the window or the keyboard changes the free area.
        space = after(next, typed)
        if Bool.random(using: &random) { space.wordX += length(-80, 80, &random) }
        if Int.random(in: 0..<4, using: &random) == 0 { space.right += length(-200, 200, &random) }
        if Int.random(in: 0..<4, using: &random) == 0 { space.bottom += length(-200, 200, &random) }
        box = CompletionBox.fit(space)
        if let fault = fault(space, box) { return XCTFail("\(fault): \(space) gave \(box)") }
      }
    }
    XCTAssertGreaterThan(seen[.below] ?? 0, 10_000)
    XCTAssertGreaterThan(seen[.above] ?? 0, 10_000)
  }

  // A view that is in no window yet, or a division by a width of 0.
  func testANumberThatIsNoneGivesNoList() {
    let good = CompletionSpace(
      wordX: 120, lineTop: 100, lineBottom: 120, left: 0, top: 24, right: 411, bottom: 524, rowHeight: 28, width: 240,
      labelInset: 34, rows: 5)
    XCTAssertEqual(CompletionBox.fit(good).height, 140)
    for length in lengths {
      for value in [Double.nan, .infinity, -.infinity] {
        var space = good
        space[keyPath: length] = value
        let none = CompletionBox(x: 0, y: 0, width: 0, height: 0, side: .unplaced, rows: 0)
        XCTAssertEqual(CompletionBox.fit(space), none, "\(length) \(value)")
      }
    }
  }

  // A side the enum does not have, from a caller in C.
  func testAnUnknownSideIsNoSide() {
    var space = cp_completion_box_in(
      word_x: 120, line_top: 100, line_bottom: 120, left: 0, top: 24, right: 411, bottom: 524, row_height: 28,
      width: 240, label_inset: 34, last_width: 0, rows: 5, side: 7)
    var box = cp_completion_box()
    cp_completion_fit_box(&space, &box)
    XCTAssertEqual(box.side, Int32(CP_COMPLETION_BELOW))
    space.rows = 0
    cp_completion_fit_box(&space, &box)
    XCTAssertEqual(box.side, Int32(CP_COMPLETION_UNPLACED))
  }
}

import CoreText
import UIKit

/// The fonts of the list, shared by its rows.
@MainActor
final class SuggestionInk {
  let style: SuggestionStyle
  /// The editor's font at its own size, for telling whether another one came.
  let font: CTFont
  let label: CTFont
  let bold: CTFont
  /// Negative for a font with no bold face, whose matched letters are drawn with a thicker edge.
  let boldStroke: CGFloat
  let small: CTFont
  let badge: CTFont

  // Measured once per text, since every letter brings back most of the same ones.
  private static let mostWidths = 20_000
  private var labels: [String: CGFloat] = [:]
  private var details: [String: CGFloat] = [:]

  init(style: SuggestionStyle, font: CTFont) {
    self.style = style
    self.font = font
    label = CTFontCreateCopyWithAttributes(font, style.labelSize, nil, nil)
    let face = CTFontCreateCopyWithSymbolicTraits(label, 0, nil, .boldTrait, .boldTrait)
    bold = face ?? label
    boldStroke = face == nil ? -3 : 0
    small = UIFont.systemFont(ofSize: style.smallSize) as CTFont
    badge = UIFont.systemFont(ofSize: style.smallSize, weight: .semibold) as CTFont
  }

  /// In bold, which the matched letters have and which is never narrower.
  func labelWidth(_ text: String) -> CGFloat { width(text, bold, &labels) }

  func smallWidth(_ text: String) -> CGFloat { width(text, small, &details) }

  private func width(_ text: String, _ font: CTFont, _ known: inout [String: CGFloat]) -> CGFloat {
    if let width = known[text] { return width }
    if known.count >= Self.mostWidths { known = [:] }
    let width = Self.width(of: Self.line(text, font))
    known[text] = width
    return width
  }

  static func width(of line: CTLine) -> CGFloat {
    CTLineGetTypographicBounds(line, nil, nil, nil).rounded(.up)
  }

  /// One line of plain text. It takes its direction from its own letters.
  static func line(_ text: String, _ font: CTFont, _ color: CGColor? = nil) -> CTLine {
    CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes(font, color)))
  }

  static func attributes(_ font: CTFont, _ color: CGColor?) -> [NSAttributedString.Key: Any] {
    var attributes: [NSAttributedString.Key: Any] = [NSAttributedString.Key(kCTFontAttributeName as String): font]
    if let color { attributes[NSAttributedString.Key(kCTForegroundColorAttributeName as String)] = color }
    return attributes
  }
}

/// One item as drawn: a row of the popup, or a chip of the strip.
final class SuggestionRow: UICollectionViewCell {
  // From the popup's edge to the badge, from the badge to the label, and behind the text.
  private static let rowBadge: CGFloat = 6
  private static let rowGap: CGFloat = 8
  static let rowEnd: CGFloat = 10
  static let detailGap: CGFloat = 16
  private static let badgeRound: CGFloat = 6
  private static let dotRadius: CGFloat = 2.5

  // A chip's parts with its edge of 1.
  private static let chipBadge: CGFloat = 6
  private static let chipGap: CGFloat = 5
  private static let chipStart: CGFloat = 12
  private static let chipEnd: CGFloat = 13
  private static let chipRound: CGFloat = 9
  private static let minChip: CGFloat = 44

  /// The item's id in the core, -1 for a message, which nobody can take.
  private(set) var item = -1
  var onTake: ((Int) -> Void)?

  private var ink: SuggestionInk?
  private var chip = false
  private var row: CompletionRow?
  private var message = ""
  private var look: SuggestionLook?
  private var on = false
  private var pressed = false

  /// From the popup's left edge to a label.
  static func labelInset(_ ink: SuggestionInk) -> CGFloat { rowBadge + ink.style.badge + rowGap }

  static func chipWidth(_ row: CompletionRow, _ look: SuggestionLook, _ ink: SuggestionInk, most: CGFloat) -> CGFloat {
    let width = chipTextStart(row, look, ink) + ink.labelWidth(row.label) + chipEnd
    return min(max(width, minChip), max(minChip, most))
  }

  // A chip of a plain name has no dot, which only keeps the labels of a column in line.
  private static func chipTextStart(_ row: CompletionRow, _ look: SuggestionLook, _ ink: SuggestionInk) -> CGFloat {
    look.colors.badge(row.kind).letter.isEmpty ? chipStart : chipBadge + ink.style.badge + chipGap
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    semanticContentAttribute = .forceLeftToRight
    backgroundColor = .clear
    isOpaque = false
    contentMode = .redraw
    isAccessibilityElement = true
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  func show(
    _ row: CompletionRow, _ look: SuggestionLook, _ ink: SuggestionInk, chip: Bool, selected: Bool, pressed: Bool
  ) {
    item = row.id
    self.row = row
    self.look = look
    self.ink = ink
    self.chip = chip
    accessibilityLabel = SuggestionText.name(row, look.labels)
    accessibilityTraits = .button
    paint(selected: selected, pressed: pressed)
    setNeedsDisplay()
  }

  func show(message: String, _ look: SuggestionLook, _ ink: SuggestionInk, chip: Bool) {
    item = -1
    row = nil
    self.message = message
    self.look = look
    self.ink = ink
    self.chip = chip
    accessibilityLabel = message
    accessibilityTraits = .staticText
    paint(selected: false, pressed: false)
    setNeedsDisplay()
  }

  /// The colors of the highlighted row count for a pressed one too.
  func paint(selected: Bool, pressed: Bool) {
    if selected { accessibilityTraits.insert(.selected) } else { accessibilityTraits.remove(.selected) }
    let on = selected || pressed
    if on == self.on && pressed == self.pressed { return }
    self.on = on
    self.pressed = pressed
    setNeedsDisplay()
  }

  override func accessibilityActivate() -> Bool {
    if item < 0 { return false }
    onTake?(item)
    return true
  }

  override func draw(_ rect: CGRect) {
    guard let context = UIGraphicsGetCurrentContext(), let ink, let look else { return }
    let colors = look.colors
    let middle = bounds.height / 2
    guard let row else {
      let line = SuggestionInk.line(message, ink.small, colors.detail)
      draw(line, x: chip ? 0 : Self.labelInset(ink), baseline: centered(ink.small, middle), context)
      return
    }
    if chip {
      let box = CGPath(
        roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), cornerWidth: Self.chipRound, cornerHeight: Self.chipRound,
        transform: nil)
      if pressed { fill(box, colors.selected, context) }
      context.addPath(box)
      context.setStrokeColor(colors.border)
      context.setLineWidth(1)
      context.strokePath()
    } else if pressed {
      fill(CGPath(rect: bounds, transform: nil), colors.selected, context)
    }
    let badge = colors.badge(row.kind)
    if !chip || !badge.letter.isEmpty { draw(badge, ink, middle, context) }
    let start = chip ? Self.chipTextStart(row, look, ink) : Self.labelInset(ink)
    let room = bounds.width - start - (chip ? Self.chipEnd : Self.rowEnd)
    let baseline = centered(ink.label, middle)
    // The label takes what it needs, and the detail what is left.
    var label = labelLine(row, colors, ink)
    var taken = SuggestionInk.width(of: label)
    if taken > room {
      let end = SuggestionInk.line("\u{2026}", ink.label, on ? colors.selectedForeground : colors.foreground)
      guard let cut = CTLineCreateTruncatedLine(label, Double(room), .end, end) else { return }
      label = cut
      taken = room
    }
    draw(label, x: start, baseline: baseline, context)
    let left = room - taken - Self.detailGap
    if chip || row.detail.isEmpty || left <= 0 { return }
    let color = on ? colors.selectedDetail : colors.detail
    let whole = SuggestionInk.line(Self.oneLine(row.detail), ink.small, color)
    let end = SuggestionInk.line("\u{2026}", ink.small, color)
    guard let detail = CTLineCreateTruncatedLine(whole, Double(left), .end, end) else { return }
    draw(detail, x: bounds.width - Self.rowEnd - SuggestionInk.width(of: detail), baseline: baseline, context)
  }

  private func labelLine(_ row: CompletionRow, _ colors: PopupColors, _ ink: SuggestionInk) -> CTLine {
    let text = NSMutableAttributedString(
      string: Self.oneLine(row.label),
      attributes: SuggestionInk.attributes(ink.label, on ? colors.selectedForeground : colors.foreground))
    var matched = SuggestionInk.attributes(ink.bold, on ? colors.selectedMatch : colors.match)
    matched[NSAttributedString.Key(kCTStrokeWidthAttributeName as String)] = ink.boldStroke
    for run in SuggestionText.matchedRuns(row.label, row.matched) {
      text.addAttributes(matched, range: NSRange(location: run.start, length: run.end - run.start))
    }
    return CTLineCreateWithAttributedString(text)
  }

  // As long as before, so the offsets of the matched letters stay right.
  private static func oneLine(_ text: String) -> String {
    if !text.utf16.contains(10) { return text }
    return String(String.UnicodeScalarView(text.unicodeScalars.map { $0 == "\n" ? " " : $0 }))
  }

  private func draw(_ badge: KindBadge, _ ink: SuggestionInk, _ middle: CGFloat, _ context: CGContext) {
    let side = ink.style.badge
    let box = CGRect(x: chip ? Self.chipBadge : Self.rowBadge, y: middle - side / 2, width: side, height: side)
    let color = on ? badge.selectedColor : badge.color
    if badge.letter.isEmpty {
      let dot = CGRect(x: box.midX, y: box.midY, width: 0, height: 0).insetBy(dx: -Self.dotRadius, dy: -Self.dotRadius)
      return fill(CGPath(ellipseIn: dot, transform: nil), color, context)
    }
    fill(
      CGPath(roundedRect: box, cornerWidth: Self.badgeRound, cornerHeight: Self.badgeRound, transform: nil), badge.fill,
      context)
    let letter = SuggestionInk.line(badge.letter, ink.badge, color)
    let width = CTLineGetTypographicBounds(letter, nil, nil, nil)
    draw(letter, x: box.midX - width / 2, baseline: centered(ink.badge, middle), context)
  }

  private func fill(_ path: CGPath, _ color: CGColor, _ context: CGContext) {
    context.addPath(path)
    context.setFillColor(color)
    context.fillPath()
  }

  // The baseline counts and not the box, since a font that stands in for a missing letter can be higher.
  private func draw(_ line: CTLine, x: CGFloat, baseline: CGFloat, _ context: CGContext) {
    context.saveGState()
    context.translateBy(x: x, y: baseline)
    context.scaleBy(x: 1, y: -1)
    context.textMatrix = .identity
    context.textPosition = .zero
    CTLineDraw(line, context)
    context.restoreGState()
  }

  private func centered(_ font: CTFont, _ middle: CGFloat) -> CGFloat {
    let scale = max(1, traitCollection.displayScale)
    let baseline = middle + (CTFontGetAscent(font) - CTFontGetDescent(font)) / 2
    return (baseline * scale).rounded() / scale
  }
}

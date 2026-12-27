import CoreGraphics

/// The colors of the suggestion list. JavaScript works them out, so the platforms draw the same.
struct PopupColors {
  let background: CGColor
  let foreground: CGColor
  /// The names on the highlighted row.
  let selectedForeground: CGColor
  let detail: CGColor
  let selectedDetail: CGColor
  let border: CGColor
  let selected: CGColor
  /// The typed letters in a label, drawn in bold.
  let match: CGColor
  let selectedMatch: CGColor
  /// In the order of `CompletionKind`.
  let badges: [KindBadge]

  /// An older JavaScript bundle can know fewer kinds, and its last badge is the one of a plain name.
  func badge(_ kind: CompletionKind) -> KindBadge {
    badges[min(Int(kind.rawValue), badges.count - 1)]
  }
}

/// `color` is the letter, or a small dot when `letter` is empty. `fill` is the square behind it, clear without a letter.
struct KindBadge {
  let letter: String
  let color: CGColor
  /// The letter on the highlighted row.
  let selectedColor: CGColor
  let fill: CGColor

  /// A `fill` that is no color is clear, so it never hides the row.
  init(letter: String, color: String, selectedColor: String, fill: String) {
    self.letter = letter
    self.color = ThemeColors.parse(css: color) ?? ThemeColors.default.foreground
    self.selectedColor = ThemeColors.parse(css: selectedColor) ?? ThemeColors.default.foreground
    self.fill = ThemeColors.parse(css: fill) ?? ThemeColors.color(0, 0, 0, 0)
  }
}

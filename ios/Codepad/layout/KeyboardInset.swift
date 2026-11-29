import CoreGraphics

/// The arithmetic behind KeyboardInsetTracker, kept pure so swift test covers it.
enum KeyboardInset {
  /// Points of the view covered by the keyboard, both measured in window coordinates. A keyboard frame
  /// below the window (hidden) counts as the window bottom.
  static func overlap(viewBottomInWindow: CGFloat, windowHeight: CGFloat, keyboardTop: CGFloat) -> CGFloat {
    max(0, viewBottomInWindow - min(keyboardTop, windowHeight))
  }

  /// Whether a keyboard layout guide's top sits above where it rests with the keyboard down, both in window points.
  static func isUp(keyboardTop: CGFloat, restingTop: CGFloat) -> Bool {
    keyboardTop < restingTop - 0.5
  }
}

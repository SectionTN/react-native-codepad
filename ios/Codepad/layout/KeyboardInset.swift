import CoreGraphics

/// The keyboard on the screen, in points from the bottom of its window. The safe area under it counts too.
struct Keyboard: Equatable {
  /// What it takes in this frame, while it slides too.
  var now: CGFloat = 0
  /// What it takes once it rests.
  var rest: CGFloat = 0
}

/// What the top of the keyboard's layout guide says, in window points.
struct KeyboardGuide {
  /// Where it is in this frame.
  private(set) var top = CGFloat.greatestFiniteMagnitude
  /// Where it will be once the keyboard is still.
  private(set) var rest = CGFloat.greatestFiniteMagnitude
  private var windowHeight: CGFloat = 0

  /// The keyboard is still.
  mutating func settle(at top: CGFloat, windowHeight: CGFloat) {
    self.top = top
    self.windowHeight = windowHeight
    rest = top
  }

  /// The system says where a motion will end, before it begins.
  mutating func willRest(at rest: CGFloat) {
    self.rest = rest
  }

  mutating func rides(at top: CGFloat) {
    self.top = top
  }

  /// The guide moved with no motion under way. Lower in the same window is a finger that pulls the keyboard, which
  /// rests where it was until the finger lifts. False when nothing changed.
  @discardableResult
  mutating func moved(to top: CGFloat, windowHeight: CGFloat) -> Bool {
    if top <= rest || windowHeight != self.windowHeight { return refresh(at: top, windowHeight: windowHeight) }
    if top == self.top { return false }
    self.top = top
    return true
  }

  /// Takes the guide as it is for a keyboard that is still, whatever was heard before. False when nothing changed.
  mutating func refresh(at top: CGFloat, windowHeight: CGFloat) -> Bool {
    let news = top != self.top || top != rest
    settle(at: top, windowHeight: windowHeight)
    return news
  }
}

/// What the caret's row stays over: `top` in window points, raised by the bars that stand on it.
struct CaretFloor {
  let top: CGFloat
  let raise: CGFloat

  /// The lowest window y the row may use.
  var limit: CGFloat { top - raise }
}

/// The arithmetic behind KeyboardInsetTracker, kept pure so swift test covers it.
enum KeyboardInset {
  // Less than any keyboard with keys takes. The shortcut bar of an iPad takes about 70.
  private static let lowest: CGFloat = 120

  /// Points of the view covered by the keyboard, both measured in window coordinates. A keyboard frame
  /// below the window (hidden) counts as the window bottom.
  static func overlap(viewBottomInWindow: CGFloat, windowHeight: CGFloat, keyboardTop: CGFloat) -> CGFloat {
    max(0, viewBottomInWindow - min(keyboardTop, windowHeight))
  }

  /// Whether a keyboard layout guide's top sits above where it rests with the keyboard down, both in window points.
  static func isUp(keyboardTop: CGFloat, restingTop: CGFloat) -> Bool {
    keyboardTop < restingTop - 0.5
  }

  /// Where the guide rests under a keyboard with this end frame in window points: never below where it is with none.
  /// Nil for a keyboard that floats, which the guide does not follow.
  static func endTop(of frame: CGRect, windowHeight: CGFloat, restingTop: CGFloat) -> CGFloat? {
    frame.maxY < windowHeight - 0.5 ? nil : min(frame.minY, restingTop)
  }

  /// Whether the keyboard rests at the bottom with a top to stand on. `bar` is the bottom safe area.
  static func docked(_ keyboard: Keyboard, bar: CGFloat) -> Bool {
    keyboard.rest - bar > lowest
  }

  /// The part of `strip` a keyboard brings with it. It grows with the keyboard, so the text over it does not jump.
  static func roomOnKeyboard(_ keyboard: Keyboard, bar: CGFloat, strip: CGFloat) -> CGFloat {
    min(max((keyboard.now - bar - lowest + strip).rounded(), 0), strip)
  }

  /// Nil with nothing in the caret's way. The app's bar of `offset` stands on the keyboard, and a strip of `strip` on
  /// that bar, or at the bottom of the window without a keyboard.
  static func caretFloor(keyboardTop: CGFloat, restingTop: CGFloat, offset: CGFloat, strip: CGFloat) -> CaretFloor? {
    let up = isUp(keyboardTop: keyboardTop, restingTop: restingTop)
    if !up && strip == 0 { return nil }
    return CaretFloor(top: up ? keyboardTop : restingTop, raise: offset + strip)
  }
}

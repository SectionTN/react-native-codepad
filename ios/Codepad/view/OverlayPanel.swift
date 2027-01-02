import UIKit

/// What stands in the window and is placed by its overlay: the list, and the bar of a snippet. It never fades or moves
/// itself but its `body`, since UIKit gives no touches to a view with an alpha of 0.
class OverlayPanel: UIView {
  /// What moves in and out.
  let body: UIView

  // Counts the motions out, so the end of one that was cut short does nothing.
  private var leaving = 0
  private var end: (any CompletionTask)?

  /// On its way out, when it still takes the touches.
  private(set) var leaves = false

  init(body: UIView) {
    self.body = body
    super.init(frame: .zero)
    isHidden = true
    for view in [self, body] { view.semanticContentAttribute = .forceLeftToRight }
    addSubview(body)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  /// On the screen, also while it moves out.
  var shows: Bool { !isHidden }

  // For the panels

  var leaveMillis: Int { 0 }

  func moveIn(fromHere: Bool) {}
  func moveOut(_ end: @escaping () -> Void) {}

  /// Cannot be seen any more, and still takes the touches.
  func hide() {}

  /// Ends a motion and looks as an open one does.
  func rest() {}

  /// The press under way takes nothing any more.
  func dropPress() {}

  // Motion

  /// Moves in, from where it is when it was on its way out.
  func enter() {
    let fromHere = leaves
    stopLeaving()
    if UIAccessibility.isReduceMotionEnabled { rest() } else { moveIn(fromHere: fromHere) }
  }

  /// Is there at once, where something like it stood until now.
  func stand() {
    stopLeaving()
    rest()
  }

  /// Moves out, then calls `done`. It takes the touches until then, also when nothing moves.
  func leave(_ done: @escaping () -> Void) {
    dropPress()
    leaving += 1
    leaves = true
    let mine = leaving
    let end: () -> Void = { [weak self] in
      guard let self, leaves, leaving == mine else { return }
      done()
    }
    if !UIAccessibility.isReduceMotionEnabled { return moveOut(end) }
    hide()
    self.end = DispatchWorkItem.onMain(after: leaveMillis) { end() }
  }

  /// Off the screen at once.
  func vanish() {
    stopLeaving()
    dropPress()
    isHidden = true
    rest()
  }

  private func stopLeaving() {
    leaves = false
    end?.cancel()
    end = nil
  }

  /// As the web's ease-out. An animation around the editor has no say in its time.
  static func animate(_ millis: Int, _ change: @escaping () -> Void, done: (() -> Void)? = nil) {
    UIView.animate(
      withDuration: Double(millis) / 1000, delay: 0,
      options: [
        .curveEaseOut, .beginFromCurrentState, .allowUserInteraction, .overrideInheritedDuration,
        .overrideInheritedCurve,
      ], animations: change, completion: { _ in done?() })
  }

  /// Tells the fingers and buttons of a press apart.
  static func pointer(_ touch: UITouch) -> Int { Int(bitPattern: ObjectIdentifier(touch)) }
}

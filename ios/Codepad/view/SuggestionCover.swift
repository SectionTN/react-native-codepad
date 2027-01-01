import UIKit

/// Lies over the place of a tap that took a row, since its second half can come after the list and the editor are gone.
final class SuggestionCover: UIView {
  // Half of the smallest place a finger needs. The editor hears of the tap and ignores a second one from further away.
  private static let reach: CGFloat = 24
  private static let doubleTapMillis = 300

  private var end: (any CompletionTask)?

  /// Covers the place around `point` of `holder`.
  func show(in holder: UIView, at point: CGPoint) {
    leave()
    UIView.performWithoutAnimation {
      frame = CGRect(x: point.x, y: point.y, width: 0, height: 0).insetBy(dx: -Self.reach, dy: -Self.reach)
      holder.addSubview(self)
    }
    end = DispatchWorkItem.onMain(after: Self.doubleTapMillis) { [weak self] in self?.leave() }
  }

  /// A list that opens meanwhile takes nothing there either.
  func stayInFront() {
    superview?.bringSubviewToFront(self)
  }

  func leave() {
    end?.cancel()
    end = nil
    removeFromSuperview()
  }
}

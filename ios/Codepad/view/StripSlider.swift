import UIKit

/// What stands on top of the keyboard and slides in from under it: the chips of a list, or the one of a snippet. The
/// panel around it cuts it, so it never shows over the app's own bar under it.
final class StripSlider: UIView {
  static let slideMillis = 160

  /// From a chip to the top of the strip and to its bottom, and from the outer ones to its sides.
  static let space: CGFloat = 5
  static let end: CGFloat = 10

  private let line = UIView()

  // What a notch takes at the sides. The strip fills it, and its chips start behind it.
  private var cutLeft: CGFloat = 0
  private var cutRight: CGFloat = 0

  /// The place of the chips in the strip.
  var insets: UIEdgeInsets {
    UIEdgeInsets(top: Self.space, left: Self.end + cutLeft, bottom: Self.space, right: Self.end + cutRight)
  }

  init() {
    super.init(frame: .zero)
    addSubview(line)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  func paint(_ colors: PopupColors) {
    backgroundColor = UIColor(cgColor: colors.background)
    line.backgroundColor = UIColor(cgColor: colors.border)
  }

  func cut(left: CGFloat, right: CGFloat) {
    cutLeft = left
    cutRight = right
  }

  /// Fills `panel`. It can be on its way in, so its frame says nothing.
  func fill(_ panel: UIView) {
    bounds = panel.bounds
    center = CGPoint(x: panel.bounds.midX, y: panel.bounds.midY)
    line.frame = CGRect(x: 0, y: 0, width: bounds.width, height: 1)
    bringSubviewToFront(line)
  }

  /// False when the window gave `panel` another width, or has other safe areas.
  func fits(_ panel: UIView) -> Bool {
    if bounds.width != panel.bounds.width { return false }
    guard let safe = panel.window?.safeAreaInsets else { return true }
    return safe.left == cutLeft && safe.right == cutRight
  }

  /// Leaves with the keyboard: only `share` of it still shows.
  func sink(to share: CGFloat) {
    layer.removeAllAnimations()
    transform = CGAffineTransform(translationX: 0, y: (1 - share) * bounds.height)
  }

  func moveIn(fromHere: Bool) {
    if !fromHere { UIView.performWithoutAnimation { sink(to: 0) } }
    OverlayPanel.animate(Self.slideMillis, { self.transform = .identity })
  }

  func moveOut(_ end: @escaping () -> Void) {
    let down = CGAffineTransform(translationX: 0, y: bounds.height)
    OverlayPanel.animate(Self.slideMillis, { self.transform = down }, done: end)
  }
}

/// A panel that stands on the keyboard.
protocol OnKeyboard: OverlayPanel {
  var slider: StripSlider { get }
}

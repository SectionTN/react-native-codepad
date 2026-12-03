import UIKit

/// Follows the window's keyboard for one view and reports the top of its keyboard layout guide in window points.
/// UIKit lays the guide out after the keyboard's animation, so a probe animated with the keyboard's curve rides along.
@MainActor
final class KeyboardInsetTracker {
  private weak var view: UIView?
  private weak var host: UIView?
  private let apply: (CGFloat) -> Void
  private let trackingView = UIView()
  private let probe = UIView()
  private var link: CADisplayLink?
  private var deadline: CFTimeInterval = 0
  private var riding = false
  private(set) var isTracking = false

  init(view: UIView, apply: @escaping (CGFloat) -> Void) {
    self.view = view
    self.apply = apply
    trackingView.isUserInteractionEnabled = false
    trackingView.translatesAutoresizingMaskIntoConstraints = false
    probe.isUserInteractionEnabled = false
  }

  /// Pins the tracking view in the view's window and applies the current top; nothing happens outside a window.
  func start() {
    guard !isTracking, let view, let window = view.window else { return }
    isTracking = true
    window.addSubview(trackingView)
    window.addSubview(probe)
    let host = Self.keyboardHost(of: view, in: window)
    self.host = host
    NSLayoutConstraint.activate([
      trackingView.topAnchor.constraint(equalTo: host.keyboardLayoutGuide.topAnchor),
      trackingView.leadingAnchor.constraint(equalTo: window.leadingAnchor),
      trackingView.trailingAnchor.constraint(equalTo: window.trailingAnchor),
      trackingView.heightAnchor.constraint(equalToConstant: 0),
    ])
    let center = NotificationCenter.default
    for name in [UIResponder.keyboardWillChangeFrameNotification, UIResponder.keyboardWillHideNotification] {
      center.addObserver(self, selector: #selector(keyboardWillMove(_:)), name: name, object: nil)
    }
    window.layoutIfNeeded()
    applyCurrent()
  }

  /// Stops following and reports no keyboard.
  func stop() {
    guard isTracking else { return }
    isTracking = false
    NotificationCenter.default.removeObserver(self)
    stopLink()
    riding = false
    probe.layer.removeAllAnimations()
    probe.removeFromSuperview()
    trackingView.removeFromSuperview()
    apply(.greatestFiniteMagnitude)
  }

  /// Where the guide's top sits with the keyboard down: the host's safe area bottom, in window points.
  func restingTop() -> CGFloat {
    guard let host, let window = host.window else { return .greatestFiniteMagnitude }
    return host.convert(CGPoint(x: 0, y: host.bounds.maxY - host.safeAreaInsets.bottom), to: window).y
  }

  @objc private func keyboardWillMove(_ note: Notification) {
    let info = note.userInfo
    let duration = info?[UIResponder.keyboardAnimationDurationUserInfoKey] as? TimeInterval ?? 0
    // From the guide's last layout, which follows a rotation or a window resize made with the keyboard down.
    let settled = trackingView.frame.minY
    let from = riding ? probe.layer.presentation()?.frame.minY ?? settled : settled
    riding = false
    if duration > 0, let end = endTop(info) {
      let curve =
        info?[UIResponder.keyboardAnimationCurveUserInfoKey] as? Int ?? UIView.AnimationCurve.easeInOut.rawValue
      UIView.performWithoutAnimation {
        probe.layer.removeAllAnimations()
        probe.frame = CGRect(x: 0, y: from, width: 0, height: 0)
      }
      UIView.animate(withDuration: duration, delay: 0, options: UIView.AnimationOptions(rawValue: UInt(curve) << 16)) {
        self.probe.frame.origin.y = end
      }
      riding = true
    }
    deadline = CACurrentMediaTime() + duration
    if link == nil {
      let link = CADisplayLink(target: self, selector: #selector(tick))
      link.add(to: .main, forMode: .common)
      self.link = link
    }
  }

  // The guide's top once a keyboard docked at the bottom settles: its end frame in window points, never below where
  // the guide rests. nil for a floating keyboard, which the guide does not follow.
  private func endTop(_ info: [AnyHashable: Any]?) -> CGFloat? {
    guard let window = trackingView.window, let space = window.windowScene?.screen.coordinateSpace,
      let end = info?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect
    else { return nil }
    let frame = window.convert(end, from: space)
    if frame.maxY < window.bounds.maxY - 0.5 { return nil }
    return min(frame.minY, restingTop())
  }

  /// Applies the in-flight edge while the keyboard animates. The last tick applies the guide's end value.
  @objc private func tick() {
    if CACurrentMediaTime() < deadline {
      // A riding tick never falls back to the guide, which already holds the end value.
      let layer = riding ? probe.layer.presentation() : trackingView.layer.presentation()
      if let layer { apply(layer.frame.minY) }
      return
    }
    stopLink()
    riding = false
    applyCurrent()
  }

  private func applyCurrent() {
    apply(trackingView.frame.minY)
  }

  private func stopLink() {
    link?.invalidate()
    link = nil
  }

  /// The window's own guide can sit at a zero frame for good; the guide of the top view under the window follows the keyboard.
  private static func keyboardHost(of view: UIView, in window: UIWindow) -> UIView {
    var host = view
    while let parent = host.superview, parent !== window { host = parent }
    return host
  }
}

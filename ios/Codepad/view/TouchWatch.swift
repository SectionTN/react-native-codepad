import UIKit
import UIKit.UIGestureRecognizerSubclass

@MainActor
protocol TouchWatchHost: AnyObject {
  func touchDown(_ touch: UITouch, _ event: UIEvent, _ watch: TouchWatch)
  func touchMoved(_ touch: UITouch)
  func touchUp(_ touch: UITouch, cancelled: Bool, _ watch: TouchWatch)
}

/// Hears every touch on a view and recognizes nothing, so it neither delays nor ends what the others make of it.
final class TouchWatch: UIGestureRecognizer {
  private weak var host: (any TouchWatchHost)?
  private var touches: Set<ObjectIdentifier> = []

  /// The fingers and buttons that are down.
  var count: Int { touches.count }

  init(host: any TouchWatchHost) {
    self.host = host
    super.init(target: nil, action: nil)
    cancelsTouchesInView = false
    delaysTouchesEnded = false
  }

  override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }

  // A scroll that begins ends the other recognizers, and this one has to hear of the lift.
  override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { false }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesBegan(touches, with: event)
    for touch in touches {
      self.touches.insert(ObjectIdentifier(touch))
      host?.touchDown(touch, event, self)
    }
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesMoved(touches, with: event)
    for touch in touches { host?.touchMoved(touch) }
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesEnded(touches, with: event)
    end(touches, cancelled: false)
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
    super.touchesCancelled(touches, with: event)
    end(touches, cancelled: true)
  }

  private func end(_ ended: Set<UITouch>, cancelled: Bool) {
    for touch in ended where touches.remove(ObjectIdentifier(touch)) != nil {
      host?.touchUp(touch, cancelled: cancelled, self)
    }
    if touches.isEmpty { state = .failed }
  }

  override func reset() {
    super.reset()
    touches = []
  }
}

import CoreGraphics

@MainActor
protocol SuggestionPressHost: AnyObject {
  func schedule(after millis: Int, _ task: @escaping @MainActor () -> Void) -> any CompletionTask

  /// The item with this id looks pressed, and no other one. -1 for none.
  func showPressed(_ id: Int)
  func take(_ id: Int)
}

/// One finger or mouse button on the list or the bar. It takes the item that was under it when it went down.
@MainActor
final class SuggestionPress {
  /// Further is a scroll.
  static let slop: CGFloat = 10
  static let showsAfterMillis = 60

  private struct Touch {
    let pointer: Int
    let id: Int
    let start: CGPoint
  }

  private unowned let host: any SuggestionPressHost
  private var touch: Touch?
  private var show: (any CompletionTask)?

  init(host: any SuggestionPressHost) {
    self.host = host
  }

  /// `id` is the item under the pointer, -1 beside them. A press before it whose end got lost is over.
  func down(_ pointer: Int, id: Int, at point: CGPoint, atOnce: Bool) {
    cancel()
    if id < 0 { return }
    touch = Touch(pointer: pointer, id: id, start: point)
    if atOnce { return host.showPressed(id) }
    // A finger that scrolls the list shows nothing.
    show = host.schedule(after: Self.showsAfterMillis) { [weak self] in self?.host.showPressed(id) }
  }

  func move(_ pointer: Int, to point: CGPoint) {
    guard let touch, touch.pointer == pointer else { return }
    if hypot(point.x - touch.start.x, point.y - touch.start.y) > Self.slop { cancel() }
  }

  func up(_ pointer: Int) {
    guard let touch, touch.pointer == pointer else { return }
    cancel()
    host.take(touch.id)
  }

  /// The press goes on and takes nothing any more.
  func cancel() {
    if touch == nil { return }
    touch = nil
    show?.cancel()
    show = nil
    host.showPressed(-1)
  }
}

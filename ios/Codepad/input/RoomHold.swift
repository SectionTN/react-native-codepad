/// Holds the strip's room as it is while a press on the editor lasts, since the text would move under it.
@MainActor
final class RoomHold {
  static let doubleClickMillis = 300

  private(set) var holds = false
  private var wait: (any CompletionTask)?
  private let schedule: (Int, @escaping @MainActor () -> Void) -> any CompletionTask
  private let released: () -> Void

  /// `released` hears that the room can change again.
  init(
    schedule: @escaping (Int, @escaping @MainActor () -> Void) -> any CompletionTask, released: @escaping () -> Void
  ) {
    self.schedule = schedule
    self.released = released
  }

  /// Also after a press whose end got lost.
  func down() {
    clear()
    holds = true
  }

  /// After a mouse or a pen it waits for the second press of a double click, which would land on another line.
  func up(finger: Bool) {
    if !holds { return }
    if finger { return release() }
    wait = schedule(Self.doubleClickMillis) { [weak self] in self?.release() }
  }

  /// A key or typed text, after which no second click comes.
  func typed() {
    if wait != nil { release() }
  }

  /// The editor leaves its window.
  func clear() {
    wait?.cancel()
    wait = nil
    holds = false
  }

  private func release() {
    clear()
    released()
  }
}

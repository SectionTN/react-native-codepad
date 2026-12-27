import Foundation

/// The hardware keys that are down. They tell their text, which UIKit sends on another path, from that of the screen.
struct HardwareKeys {
  private struct Press {
    let time: TimeInterval
    let plain: Bool
  }

  /// How long text can follow its key.
  static let delay: TimeInterval = 0.25

  // USB usages. The silent ones are Caps Lock and the modifiers, which put in no text.
  private static let enters: Set<Int> = [0x28, 0x58]
  private static let tab = 0x2B
  private static let silent = Set(0xE0...0xE7).union([0x39])

  private var down: Set<Int> = []
  private var lastUp = -TimeInterval.infinity
  private var lastEnter: Press?
  private var lastTab: Press?

  mutating func press(_ usage: Int, _ modifiers: Modifiers, at time: TimeInterval) {
    // A shortcut sends no text, and its end can get lost when it leaves the app.
    let shortcut = !modifiers.isDisjoint(with: [.command, .control])
    if !shortcut && !Self.silent.contains(usage) { down.insert(usage) }
    let press = Press(time: time, plain: modifiers.isEmpty)
    if Self.enters.contains(usage) { lastEnter = press }
    if usage == Self.tab { lastTab = press }
  }

  mutating func release(_ usage: Int, at time: TimeInterval) {
    if down.remove(usage) != nil { lastUp = time }
  }

  mutating func reset() {
    self = HardwareKeys()
  }

  /// Whether text that arrives now is from a hardware key.
  func sends(at time: TimeInterval) -> Bool {
    !down.isEmpty || time - lastUp < Self.delay
  }

  /// Whether a line break is from a plain Enter. One press counts for one line break, and only for a moment.
  mutating func takeEnter(at time: TimeInterval) -> Bool {
    defer { lastEnter = nil }
    guard let lastEnter else { return false }
    return lastEnter.plain && time - lastEnter.time < Self.delay
  }

  /// Whether a tab is from a Tab with a modifier, which is no key of the list.
  func sendsChangedTab(at time: TimeInterval) -> Bool {
    guard let lastTab else { return false }
    return !lastTab.plain && time - lastTab.time < Self.delay
  }
}

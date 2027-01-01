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
  private static let escape = 0x29
  private static let silent = Set(0xE0...0xE7).union([0x39])

  private var down: Set<Int> = []
  private var lastUp = -TimeInterval.infinity
  private var lastEnter: Press?
  private var lastTab: Press?

  // The keys that did their one thing, with the time of it, until they come up.
  private var spent: [Int: TimeInterval] = [:]

  mutating func press(_ usage: Int, _ modifiers: Modifiers, at time: TimeInterval) {
    // A shortcut sends no text, and its end can get lost when it leaves the app.
    let shortcut = !modifiers.isDisjoint(with: [.command, .control])
    // The command of a key can come before its press. An older one is from a press whose end got lost.
    if let last = spent[usage], time - last >= Self.delay { spent[usage] = nil }
    if !shortcut && !Self.silent.contains(usage) { down.insert(usage) }
    let press = Press(time: time, plain: modifiers.isEmpty)
    if Self.enters.contains(usage) { lastEnter = press }
    if usage == Self.tab { lastTab = press }
  }

  mutating func release(_ usage: Int, at time: TimeInterval) {
    spent[usage] = nil
    if down.remove(usage) != nil { lastUp = time }
  }

  mutating func reset() {
    self = HardwareKeys()
  }

  /// The key took an item of the list or moved through a snippet. Held on, it does nothing more.
  mutating func spend(_ key: Key, at time: TimeInterval) {
    for usage in Self.usages(key) { spent[usage] = time }
  }

  /// Whether the key is still down since then. Any other key or text, which is nil, ends that, since only the last key
  /// that went down repeats. The end of a press can get lost.
  mutating func stillSpent(_ key: Key?) -> Bool {
    let mine = key.map(Self.usages) ?? []
    spent = spent.filter { mine.contains($0.key) }
    return spent.keys.contains(where: down.contains)
  }

  private static func usages(_ key: Key) -> Set<Int> {
    switch key {
    case .enter: return enters
    case .tab: return [tab]
    case .escape: return [escape]
    default: return []
    }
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

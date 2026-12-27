import Foundation

/// The hardware keys that are down. They tell their text, which UIKit sends on another path, from that of the screen.
struct HardwareKeys {
  /// How long text can follow its key.
  static let delay: TimeInterval = 0.25

  // USB usages: Return and Enter, then Caps Lock and the modifiers, which put in no text.
  private static let enters: Set<Int> = [0x28, 0x58]
  private static let silent = Set(0xE0...0xE7).union([0x39])

  private var down: Set<Int> = []
  private var lastUp = -TimeInterval.infinity
  private var lastEnter = -TimeInterval.infinity

  mutating func press(_ usage: Int, at time: TimeInterval) {
    if !Self.silent.contains(usage) { down.insert(usage) }
    if Self.enters.contains(usage) { lastEnter = time }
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

  /// Whether a line break is from a hardware key. By its time, so a lost end never lends an Enter on the screen its key.
  func sendsEnter(at time: TimeInterval) -> Bool {
    time - lastEnter < Self.delay
  }
}

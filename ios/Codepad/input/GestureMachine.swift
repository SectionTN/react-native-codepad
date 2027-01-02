import Foundation

/// What the editor does with the machine's decisions. The view conforms on the main actor.
protocol GestureHost: AnyObject {
  /// A finger goes down on the text, and its press is over, also when it ended as a scroll.
  func pressBegan()
  func pressEnded()
  func offsetAt(x: CGFloat, y: CGFloat) -> Int
  /// True over empty space a decoration opened under a line, where taps leave the caret alone.
  func inGap(x: CGFloat, y: CGFloat) -> Bool
  func insideSelection(_ offset: Int) -> Bool
  func caretHit(x: CGFloat, y: CGFloat) -> Bool
  func placeCaret(_ offset: Int)
  func selectWord(_ offset: Int)
  func selectLine(_ offset: Int)
  func beginLoupe(x: CGFloat, y: CGFloat)
  func moveLoupe(x: CGFloat, y: CGFloat)
  func endLoupe()
  func showMenu()
  func yieldToScroll()
  func postLongPress(delay: TimeInterval)
  func cancelLongPress()
}

extension GestureHost {
  func pressBegan() {}
  func pressEnded() {}
  func inGap(x: CGFloat, y: CGFloat) -> Bool { false }
}

/// Touch state machine behind the editor's gesture recognizer. It sees plain points and timestamps, so taps,
/// long presses and the loupe drag are unit tested without UITouch. Handles have their own recognizers.
final class GestureMachine {
  struct Config: Sendable {
    let touchSlop: CGFloat
    let doubleTapSlop: CGFloat
    let doubleTapTimeout: TimeInterval
    let longPressTimeout: TimeInterval

    init(touchSlop: CGFloat, doubleTapSlop: CGFloat, doubleTapTimeout: TimeInterval, longPressTimeout: TimeInterval) {
      self.touchSlop = touchSlop
      self.doubleTapSlop = doubleTapSlop
      self.doubleTapTimeout = doubleTapTimeout
      self.longPressTimeout = longPressTimeout
    }
  }

  private struct Tap {
    let x: CGFloat
    let y: CGFloat
    let time: TimeInterval
  }

  private enum State {
    case idle
    case pressed
    case passed
    case loupe
  }

  private unowned let host: any GestureHost
  private let config: Config
  private var state = State.idle
  private var downX: CGFloat = 0
  private var downY: CGFloat = 0
  private var lastTap: Tap?
  private var tapCount = 0

  // The last tap that something in front of the text took, and whether the press under way is its second half.
  private var taken: Tap?
  private var secondHalf = false

  init(host: any GestureHost, config: Config) {
    self.host = host
    self.config = config
  }

  var pressed: Bool { state != .idle }

  /// A double tap that began on the suggestion list or the bar of a snippet ends on the text when that is gone by then.
  func tapTaken(x: CGFloat, y: CGFloat, time: TimeInterval) {
    taken = Tap(x: x, y: y, time: time)
  }

  /// Whether a press is the second half of that one.
  func tapRepeats(x: CGFloat, y: CGFloat, time: TimeInterval) -> Bool { near(taken, x, y, time) }

  func down(x: CGFloat, y: CGFloat, time: TimeInterval) {
    host.pressBegan()
    secondHalf = tapRepeats(x: x, y: y, time: time)
    downX = x
    downY = y
    state = .pressed
    host.postLongPress(delay: config.longPressTimeout)
  }

  func move(x: CGFloat, y: CGFloat, time: TimeInterval) {
    switch state {
    case .pressed:
      if distance(x - downX, y - downY) > config.touchSlop {
        host.cancelLongPress()
        state = .passed
        host.yieldToScroll()
      }
    case .loupe:
      host.placeCaret(host.offsetAt(x: x, y: y))
      host.moveLoupe(x: x, y: y)
    case .idle, .passed:
      break
    }
  }

  func up(x: CGFloat, y: CGFloat, time: TimeInterval) {
    host.cancelLongPress()
    switch state {
    case .pressed:
      tap(x: x, y: y, time: time)
    case .loupe:
      host.endLoupe()
      host.showMenu()
    case .idle, .passed:
      break
    }
    end()
  }

  func cancel() {
    host.cancelLongPress()
    if state == .loupe { host.endLoupe() }
    end()
  }

  private func end() {
    if state == .idle { return }
    state = .idle
    host.pressEnded()
  }

  /// The view's long press timer fired.
  func longPress() {
    if state != .pressed || host.inGap(x: downX, y: downY) { return }
    state = .loupe
    host.placeCaret(host.offsetAt(x: downX, y: downY))
    host.beginLoupe(x: downX, y: downY)
  }

  private func tap(x: CGFloat, y: CGFloat, time: TimeInterval) {
    if secondHalf || host.inGap(x: x, y: y) { return }
    let offset = host.offsetAt(x: x, y: y)
    tapCount = near(lastTap, x, y, time) ? tapCount + 1 : 1
    lastTap = Tap(x: x, y: y, time: time)
    switch tapCount {
    case 2:
      host.selectWord(offset)
    case 3:
      // The chain restarts after a triple tap, so a fourth tap is a plain tap again.
      lastTap = nil
      host.selectLine(offset)
    default:
      if host.caretHit(x: x, y: y) || host.insideSelection(offset) { host.showMenu() } else { host.placeCaret(offset) }
    }
  }

  private func near(_ tap: Tap?, _ x: CGFloat, _ y: CGFloat, _ time: TimeInterval) -> Bool {
    guard let tap else { return false }
    return time - tap.time <= config.doubleTapTimeout && distance(x - tap.x, y - tap.y) <= config.doubleTapSlop
  }

  private func distance(_ dx: CGFloat, _ dy: CGFloat) -> CGFloat {
    (dx * dx + dy * dy).squareRoot()
  }
}

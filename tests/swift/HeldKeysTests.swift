import XCTest

@testable import Codepad

final class HeldKeysTests: XCTestCase {
  private let c = 0x06
  private let o = 0x12
  private let enter = 0x28
  private let tab = 0x2B
  private let shift = 0xE1

  // A fast typist presses the next key before the last one is up.
  func testAKeyThatComesUpClearsOnlyItself() {
    var keys = HardwareKeys()
    keys.press(c, [], at: 0)
    keys.press(o, [], at: 0)
    keys.release(c, at: 1)
    XCTAssertTrue(keys.sends(at: 60))
    keys.release(o, at: 60)
    XCTAssertFalse(keys.sends(at: 61))
  }

  func testTextCanFollowAKeyThatIsAlreadyUp() {
    var keys = HardwareKeys()
    XCTAssertFalse(keys.sends(at: 0))
    keys.press(c, [], at: 0)
    keys.release(c, at: 10)
    XCTAssertTrue(keys.sends(at: 10.1))
    XCTAssertFalse(keys.sends(at: 10.3))
  }

  func testAModifierAloneSendsNothing() {
    var keys = HardwareKeys()
    keys.press(shift, .shift, at: 0)
    XCTAssertFalse(keys.sends(at: 0))
    keys.release(shift, at: 1)
    XCTAssertFalse(keys.sends(at: 1))
  }

  // Enter from the screen never takes a suggestion, not even when the end of a hardware Enter got lost.
  func testOnlyAnEnterKeyJustPressedIsAHardwareEnter() {
    var keys = HardwareKeys()
    keys.press(c, [], at: 0)
    XCTAssertFalse(keys.takeEnter(at: 0))
    keys.press(enter, [], at: 1)
    XCTAssertTrue(keys.takeEnter(at: 1))
    keys.press(enter, [], at: 1)
    XCTAssertFalse(keys.takeEnter(at: 2))
    keys.press(enter, [], at: 3)
    keys.reset()
    XCTAssertFalse(keys.takeEnter(at: 3))
    XCTAssertFalse(keys.sends(at: 3))
  }

  // The Enter of the screen can follow right after, for the next word.
  func testOneHardwareEnterCountsForOneLineBreak() {
    var keys = HardwareKeys()
    keys.press(enter, [], at: 1)
    XCTAssertTrue(keys.takeEnter(at: 1))
    XCTAssertFalse(keys.takeEnter(at: 1.1))
  }

  // An open list takes plain keys only, so these keep what they do without it.
  func testEnterAndTabWithAModifierAreNotTheOnesOfTheList() {
    for modifier in [Modifiers.shift, .option, .command, .control] {
      var keys = HardwareKeys()
      keys.press(enter, [], at: 0)
      keys.press(enter, modifier, at: 0.1)
      XCTAssertFalse(keys.takeEnter(at: 0.1), "\(modifier)")
      XCTAssertFalse(keys.sendsChangedTab(at: 0), "Tab of the screen")
      keys.press(tab, modifier, at: 1)
      XCTAssertTrue(keys.sendsChangedTab(at: 1), "\(modifier)")
      XCTAssertFalse(keys.sendsChangedTab(at: 2), "\(modifier)")
      keys.press(tab, [], at: 2)
      XCTAssertFalse(keys.sendsChangedTab(at: 2))
    }
  }

  // The end of one can get lost when it leaves the app.
  func testAShortcutSendsNoText() {
    for modifier in [Modifiers.command, .control] {
      var keys = HardwareKeys()
      keys.press(tab, modifier, at: 0)
      XCTAssertFalse(keys.sends(at: 0), "\(modifier)")
    }
    var keys = HardwareKeys()
    keys.press(c, [.shift, .option], at: 0)
    XCTAssertTrue(keys.sends(at: 0))
  }

  // UIKit sends a key that is held again and again.
  func testAKeyThatDidItsOneThingDoesNothingMoreUntilItComesUp() {
    for (key, usage) in [(Key.tab, tab), (.enter, enter), (.escape, 0x29)] {
      var keys = HardwareKeys()
      keys.press(usage, [], at: 0)
      XCTAssertFalse(keys.stillSpent(key))
      keys.spend(key, at: 0)
      XCTAssertTrue(keys.stillSpent(key), "\(key)")
      keys.release(usage, at: 0.05)
      // A fast second press.
      keys.press(usage, [], at: 0.1)
      XCTAssertFalse(keys.stillSpent(key), "the next press of \(key)")
    }
  }

  // Else the Enter of the screen would do nothing once the end of a hardware one got lost.
  func testAnotherKeyOrTextEndsTheHold() {
    for other in [Key.down, .tab, nil] {
      var keys = HardwareKeys()
      keys.press(enter, [], at: 0)
      keys.spend(.enter, at: 0)
      XCTAssertFalse(keys.stillSpent(other))
      XCTAssertFalse(keys.stillSpent(.enter), "after \(String(describing: other))")
    }
  }

  // UIKit does not say which of the two it sends first.
  func testTheCommandOfAKeyCanComeBeforeItsPress() {
    var keys = HardwareKeys()
    keys.spend(.escape, at: 1)
    XCTAssertFalse(keys.stillSpent(.escape), "no press is known, so nothing would end it")
    keys.press(0x29, [], at: 1.01)
    XCTAssertTrue(keys.stillSpent(.escape))
    // Its end got lost.
    keys.press(0x29, [], at: 9)
    XCTAssertFalse(keys.stillSpent(.escape))
  }
}

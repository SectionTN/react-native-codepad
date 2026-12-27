import XCTest

@testable import Codepad

final class HeldKeysTests: XCTestCase {
  private let c = 0x06
  private let o = 0x12
  private let enter = 0x28
  private let shift = 0xE1

  // A fast typist presses the next key before the last one is up.
  func testAKeyThatComesUpClearsOnlyItself() {
    var keys = HardwareKeys()
    keys.press(c, at: 0)
    keys.press(o, at: 0)
    keys.release(c, at: 1)
    XCTAssertTrue(keys.sends(at: 60))
    keys.release(o, at: 60)
    XCTAssertFalse(keys.sends(at: 61))
  }

  func testTextCanFollowAKeyThatIsAlreadyUp() {
    var keys = HardwareKeys()
    XCTAssertFalse(keys.sends(at: 0))
    keys.press(c, at: 0)
    keys.release(c, at: 10)
    XCTAssertTrue(keys.sends(at: 10.1))
    XCTAssertFalse(keys.sends(at: 10.3))
  }

  func testAModifierAloneSendsNothing() {
    var keys = HardwareKeys()
    keys.press(shift, at: 0)
    XCTAssertFalse(keys.sends(at: 0))
    keys.release(shift, at: 1)
    XCTAssertFalse(keys.sends(at: 1))
  }

  // Enter from the screen never takes a suggestion, not even when the end of a hardware Enter got lost.
  func testOnlyAnEnterKeyJustPressedIsAHardwareEnter() {
    var keys = HardwareKeys()
    keys.press(c, at: 0)
    XCTAssertFalse(keys.sendsEnter(at: 0))
    keys.press(enter, at: 1)
    XCTAssertTrue(keys.sendsEnter(at: 1))
    XCTAssertFalse(keys.sendsEnter(at: 2))
    keys.press(enter, at: 3)
    keys.reset()
    XCTAssertFalse(keys.sendsEnter(at: 3))
    XCTAssertFalse(keys.sends(at: 3))
  }
}

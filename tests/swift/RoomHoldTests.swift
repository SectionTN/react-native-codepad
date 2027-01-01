import XCTest

@testable import Codepad

@MainActor
final class RoomHoldTests: XCTestCase {
  private final class Wait: CompletionTask {
    let millis: Int
    let run: @MainActor () -> Void
    var cancelled = false

    init(millis: Int, run: @escaping @MainActor () -> Void) {
      self.millis = millis
      self.run = run
    }

    func cancel() { cancelled = true }
  }

  private var wait: Wait?
  private var released = 0
  private lazy var hold = RoomHold(
    schedule: { [unowned self] millis, task in
      let wait = Wait(millis: millis, run: task)
      self.wait = wait
      return wait
    },
    released: { [unowned self] in released += 1 })

  func testTheTextMovesOnlyOnceTheFingerIsUp() {
    hold.down()
    XCTAssertTrue(hold.holds)
    hold.typed()
    XCTAssertTrue(hold.holds, "a letter during a press")
    hold.up(finger: true)
    XCTAssertFalse(hold.holds)
    XCTAssertEqual(released, 1)
    XCTAssertNil(wait)
  }

  func testTheSecondPressOfADoubleClickLandsOnTheSameLine() {
    hold.down()
    hold.up(finger: false)
    XCTAssertEqual(wait?.millis, 300)
    XCTAssertTrue(hold.holds)
    hold.down()
    XCTAssertEqual(wait?.cancelled, true, "the second press waits for its own end")
    hold.up(finger: false)
    XCTAssertEqual(released, 0)
    wait?.run()
    XCTAssertFalse(hold.holds)
    XCTAssertEqual(released, 1)
  }

  func testALetterEndsTheWaitAtOnce() {
    hold.down()
    hold.up(finger: false)
    hold.typed()
    XCTAssertFalse(hold.holds)
    XCTAssertEqual(released, 1)
    XCTAssertEqual(wait?.cancelled, true)
  }

  func testAPressWhoseEndGotLostHoldsNothingAfterTheNextOne() {
    hold.down()
    hold.down()
    hold.up(finger: true)
    XCTAssertFalse(hold.holds)
    hold.up(finger: true)
    XCTAssertEqual(released, 1)
  }
}

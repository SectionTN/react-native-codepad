import XCTest

@testable import Codepad

final class UnheardChangesTests: XCTestCase {
  private func unheard(_ change: Change, beforeCaret: Bool) -> UnheardChanges {
    UnheardChanges([SidedChange(change: change, beforeCaret: beforeCaret)])
  }

  private func put(_ start: Int, _ text: String) -> Change { Change(start: start, removed: "", inserted: text, revision: 0) }

  private func take(_ start: Int, _ length: Int) -> Change {
    Change(start: start, removed: String(repeating: "x", count: length), inserted: "", revision: 0)
  }

  func testAPlaceRightAtAChangeIsOnTheSideOfTheCaret() {
    XCTAssertEqual([3, 4].map { unheard(put(4, "hello"), beforeCaret: true).offset($0) }, [3, 9])
    XCTAssertEqual([4, 5].map { unheard(put(4, "hello"), beforeCaret: false).offset($0) }, [4, 10])
    let gone = unheard(take(4, 3), beforeCaret: false)
    XCTAssertEqual([4, 5, 7, 8].map { gone.offset($0) }, [4, 4, 4, 5], "inside of what went away")
  }

  func testTheKeyboardsOwnEditMovesOnlyWhatIsBehindIt() {
    var copies = unheard(put(10, "hello"), beforeCaret: false)
    copies.typed(put(2, "ab"))
    XCTAssertEqual([11, 12, 13].map { copies.offset($0) }, [11, 12, 18])
    copies.typed(put(17, "cd"))
    XCTAssertEqual([12, 13].map { copies.offset($0) }, [12, 18])
    copies.typed(take(0, 4))
    XCTAssertEqual([8, 9].map { copies.offset($0) }, [8, 14])
  }

  // A long Backspace can reach into the copy next to the stop.
  func testAnEditThatTakesAPartOfAChangeAlongKeepsThePlacesBehindBoth() {
    var front = unheard(put(10, "hello"), beforeCaret: true)
    front.typed(take(8, 4))
    XCTAssertEqual(front.offset(10), 13, "12 in the text before")
    var back = unheard(put(10, "hello"), beforeCaret: true)
    back.typed(take(13, 5))
    XCTAssertEqual(back.offset(11), 14, "14 before")
    var around = unheard(Change(start: 10, removed: "four", inserted: "x", revision: 0), beforeCaret: true)
    around.typed(take(9, 3))
    XCTAssertEqual(around.offset(10), 10, "16 before")
  }

  // The system can hold a place for longer than the next one it reads.
  func testEachPlaceIsMovedByWhatCameAfterIt() {
    var all = UnheardChanges()
    let first = all.stamp
    all.add(SidedChange(change: put(0, "ab"), beforeCaret: true))
    let second = all.stamp
    XCTAssertEqual([all.offset(5, since: first), all.offset(5, since: second)], [7, 5])
    all.typed(put(0, "x"))
    all.add(SidedChange(change: put(1, "cde"), beforeCaret: true))
    XCTAssertEqual([first, second, all.stamp].map { all.offset(6, since: $0) }, [11, 9, 6])
    all.clear()
    XCTAssertTrue(all.isEmpty)
    XCTAssertEqual(all.offset(6, since: second), 6)
    XCTAssertGreaterThan(all.stamp, second, "a place from before it is no new one")
  }

  func testThereIsAnEndToWhatIsKept() {
    var all = UnheardChanges()
    for _ in 0..<5000 { all.add(SidedChange(change: put(0, "a"), beforeCaret: true)) }
    XCTAssertLessThanOrEqual(all.count, UnheardChanges.most)
    XCTAssertEqual(all.stamp, 5000)
    XCTAssertEqual(all.offset(3, since: 4900), 103)
  }
}

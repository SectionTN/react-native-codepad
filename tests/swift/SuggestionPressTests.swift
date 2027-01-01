import CoreGraphics
import XCTest

@testable import Codepad

@MainActor
final class SuggestionPressTests: XCTestCase {
  private final class Host: SuggestionPressHost {
    var log: [String] = []
    var task: (@MainActor () -> Void)?

    private struct Task: CompletionTask {
      let host: Host
      func cancel() { MainActor.assumeIsolated { host.task = nil } }
    }

    func schedule(after millis: Int, _ task: @escaping @MainActor () -> Void) -> any CompletionTask {
      log.append("in \(millis)")
      self.task = task
      return Task(host: self)
    }

    func showPressed(_ id: Int) { log.append("show \(id)") }
    func take(_ id: Int) { log.append("take \(id)") }

    var taken: [String] { log.filter { $0.hasPrefix("take") } }
  }

  private let host = Host()
  private lazy var press = SuggestionPress(host: host)

  private func finger(_ pointer: Int = 0, id: Int = 7) {
    press.down(pointer, id: id, at: CGPoint(x: 50, y: 50), atOnce: false)
  }

  func testATapTakesTheItemThatWasUnderTheFingerWhenItWentDown() {
    finger()
    press.move(0, to: CGPoint(x: 56, y: 58))
    press.up(0)
    XCTAssertEqual(host.log, ["in 60", "show -1", "take 7"])
    XCTAssertNil(host.task, "nothing looks pressed later")
  }

  func testAFingerThatRestsLooksPressedAfter60MillisAndAMouseAtOnce() {
    finger()
    host.task?()
    XCTAssertEqual(host.log, ["in 60", "show 7"])
    host.log = []
    press.down(0, id: 9, at: .zero, atOnce: true)
    XCTAssertEqual(host.log, ["show -1", "show 9"])
  }

  func testAFingerThatScrollsTheListTakesNothing() {
    finger()
    press.move(0, to: CGPoint(x: 50, y: 61))
    press.move(0, to: CGPoint(x: 50, y: 50))
    press.up(0)
    XCTAssertEqual(host.taken, [])
    XCTAssertNil(host.task)
  }

  func testASecondFingerNeitherEndsNorTakesOverTheTapOfTheFirst() {
    finger(0)
    press.move(1, to: CGPoint(x: 400, y: 400))
    press.up(1)
    XCTAssertEqual(host.taken, [])
    press.up(0)
    XCTAssertEqual(host.taken, ["take 7"])
  }

  // The system can lose the end of a touch.
  func testAPressThatNeverEndedDoesNotReachTheNextOne() {
    finger(id: 7)
    finger(id: -1)
    press.up(0)
    XCTAssertEqual(host.taken, [])
    finger(id: 8)
    press.up(0)
    press.up(0)
    XCTAssertEqual(host.taken, ["take 8"])
  }
}

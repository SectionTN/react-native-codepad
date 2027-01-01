import CoreGraphics
import Foundation
import XCTest

@testable import Codepad

/// An editor with its suggestion list, driven as the view drives it, on a clock and a task queue of its own.
@MainActor
final class CompletionHarness: CompletionHost {
  private final class Clock: @unchecked Sendable {
    var now: Int64 = 1000
  }

  private final class Task: CompletionTask {
    let due: Int64
    let run: @MainActor () -> Void
    var cancelled = false

    init(due: Int64, run: @escaping @MainActor () -> Void) {
      self.due = due
      self.run = run
    }

    func cancel() { cancelled = true }
  }

  enum Asked: Equatable {
    case request(CompletionRequest, textBefore: String)
    /// Nobody waits for the last one any more.
    case none
  }

  private let clock: Clock
  let core: EditorCore
  let session: MarkedTextSession
  private(set) var list: CompletionController!

  private(set) var asked: [Asked] = []
  private var lists: [CompletionList] = []
  private var tasks: [Task] = []
  /// The last task handed over, cancelled or not.
  private(set) var lastTask: (@MainActor () -> Void)?

  var listens = true
  /// A list that opens now is drawn as a strip.
  var asStrip = false
  /// Where the view draws offset 0, nil for a line it does not draw.
  var origin: CGPoint? = CGPoint(x: 40, y: 10)
  var placesRead = 0
  var framesAsked = 0
  /// Each sync reads the snapshot once.
  var syncs = 0

  init(_ text: String = "", _ config: CompletionConfig = CompletionConfig(enabled: true)) {
    let clock = Clock()
    self.clock = clock
    core = EditorCore(text, clock: { clock.now })
    session = MarkedTextSession(core: core)
    list = CompletionController(core: core, host: self)
    let changed: () -> Void = { [weak self] in MainActor.assumeIsolated { self?.list.touch() } }
    core.onChange = { _, _ in changed() }
    core.onSelectionChange = { _ in changed() }
    list.configure(config)
    core.setSelection(anchor: text.utf16.count, head: text.utf16.count)
    list.flush()
    syncs = 0
  }

  var snapshot: Snapshot? {
    syncs += 1
    return nil
  }

  var listener: ((CompletionList) -> Void)? { listens ? { [weak self] in self?.lists.append($0) } : nil }
  var suspended: Bool { session.marked != nil }
  var strip: Bool { asStrip }

  func schedule(after millis: Int, _ task: @escaping @MainActor () -> Void) -> any CompletionTask {
    let made = Task(due: clock.now + Int64(millis), run: task)
    tasks.append(made)
    lastTask = task
    return made
  }

  func request(_ request: CompletionRequest, textBefore: String) { asked.append(.request(request, textBefore: textBefore)) }
  func dropRequest() { asked.append(.none) }

  func place(at offset: Int) -> CGRect? {
    placesRead += 1
    return origin.map { CGRect(x: $0.x + CGFloat(offset) * 8, y: $0.y, width: 2, height: 20) }
  }

  func changed() { framesAsked += 1 }

  var posted: Int { tasks.filter { !$0.cancelled }.count }

  /// The requests that were sent, without the notes that nobody waits.
  var requests: [CompletionRequest] {
    asked.compactMap { if case .request(let request, _) = $0 { request } else { nil } }
  }

  var textBefore: String? {
    if case .request(_, let text)? = asked.last { text } else { nil }
  }

  /// Without a frame nothing syncs what is pending, as between two calls of one group.
  func pass(_ millis: Int64, frame: Bool = true) {
    if frame { list.flush() }
    clock.now += millis
    while let at = tasks.firstIndex(where: { $0.cancelled || $0.due <= clock.now }) {
      let task = tasks.remove(at: at)
      if !task.cancelled { task.run() }
    }
  }

  func input(_ input: CompletionController.Input, _ block: () -> Void) {
    list.beginInput()
    block()
    list.endInput(input)
  }

  /// One call of UITextInput, as the view hands it on. No frame comes before the next one.
  func call(_ name: String, _ args: [Any] = [], onScreen: Bool = true) {
    let known = ["insertText": .text, "deleteBackward": .edit, "replace": .edit, "setMarkedText": .edit, "unmarkText": .edit]
      as [String: CompletionController.Input]
    if name == "insertText" || name == "deleteBackward" { list.onScreen = onScreen }
    input(known[name] ?? .edit) { XCTAssertTrue(Recordings.run(name, args, on: session), "unknown call \(name)") }
  }

  /// One call and one frame per letter, from a hardware keyboard unless `onScreen`.
  func type(_ letters: String, onScreen: Bool = false) {
    for letter in letters {
      call("insertText", [String(letter)], onScreen: onScreen)
      list.flush()
    }
  }

  /// The provider's answer to its last request.
  func answer(_ labels: String...) { answer(labels) }

  func answer(_ labels: [String]) {
    var items: [Int32] = []
    for label in labels {
      items += [Int32(label.utf16.count), -1, -1, -1, -1, CompletionKind.text.rawValue, 0, -1, -1, 0]
    }
    list.answer(requests.last?.id ?? 0, items: items, text: labels.joined(), incomplete: false)
  }

  /// What the next frame sends, nil for nothing.
  func event(file: StaticString = #filePath, line: UInt = #line) -> CompletionList? {
    lists = []
    list.flush()
    list.report()
    XCTAssertLessThanOrEqual(lists.count, 1, "one event per frame", file: file, line: line)
    return lists.last
  }
}

extension CompletionList {
  var labels: [String] { rows.map(\.label) }
}

import CoreGraphics
import XCTest

@testable import Codepad

@MainActor
final class SuggestionControllerTests: XCTestCase {
  private static let labels = CompletionLabels(
    loading: "Loading", empty: "Nothing", counts: (1...100).map { "\($0) words" },
    kinds: Array(repeating: "", count: 11))
  private static let drawn = CompletionConfig(enabled: true, display: .auto, labels: labels)
  private static let provider = CompletionConfig(
    enabled: true, builtIn: false, provider: true, display: .auto, labels: labels)

  private static func look() -> SuggestionLook {
    let black = CGColor(gray: 0, alpha: 1)
    let badge = KindBadge(letter: "", color: "#000", selectedColor: "#000", fill: "#000")
    let colors = PopupColors(
      background: black, foreground: black, selectedForeground: black, detail: black, selectedDetail: black,
      border: black, selected: black, match: black, selectedMatch: black, badges: [badge])
    return SuggestionLook(colors: colors, labels: labels)
  }

  /// The list on a screen that remembers what it was asked to draw.
  @MainActor
  private final class Screen: SuggestionScreen {
    let t: CompletionHarness
    private(set) var controller: SuggestionController!
    var frames: [SuggestionFrame] = []
    var said: [String] = []
    var held = 0
    var room = true
    var inView = true
    var closing: (() -> Void)?
    var vanished = 0
    var look: SuggestionLook? = SuggestionControllerTests.look()
    var stripStands = false { didSet { t.asStrip = stripStands } }
    var chipWaits = false

    init(_ text: String = "console ", _ config: CompletionConfig = SuggestionControllerTests.drawn) {
      t = CompletionHarness(text, config)
      t.listens = false
      controller = SuggestionController(list: t.list, screen: self)
    }

    var list: CompletionController { t.list }

    func wordInView() -> Bool { inView }

    func show(_ frame: SuggestionFrame) -> Bool {
      if room { frames.append(frame) }
      return room
    }

    func stays() { held += 1 }
    func close(_ done: @escaping () -> Void) { closing = done }
    func vanish() { vanished += 1 }
    func say(_ text: String) { said.append(text) }

    func schedule(after millis: Int, _ task: @escaping @MainActor () -> Void) -> any CompletionTask {
      t.schedule(after: millis, task)
    }

    func wake() { t.framesAsked += 1 }

    /// What the next frame draws, nil for nothing.
    @discardableResult
    func frame() -> SuggestionFrame? {
      frames = []
      list.flush()
      controller.draw()
      XCTAssertLessThanOrEqual(frames.count, 1)
      return frames.last
    }

    func answered(_ labels: String...) {
      t.pass(100)
      t.answer(labels)
    }
  }

  func testTheListShowsInTheFrameOfTheLetterWithoutAListener() throws {
    let s = Screen()
    s.t.type("c")
    XCTAssertNil(s.frame())
    s.t.framesAsked = 0
    s.t.type("o")
    XCTAssertGreaterThan(s.t.framesAsked, 0, "a frame is asked for")
    let first = try XCTUnwrap(s.frame())
    XCTAssertEqual([first.opens, first.enters, first.fresh], [true, true, true])
    XCTAssertEqual([first.count, first.selected], [1, 0])
    XCTAssertEqual(s.controller.phase, .open)
    s.t.type("n")
    let next = try XCTUnwrap(s.frame())
    XCTAssertEqual([next.opens, next.enters, next.changed], [false, false, true], "a letter moves nothing in")
    XCTAssertFalse(next.onlyHighlight, "the letters that match are others")
    XCTAssertEqual(s.frame()?.changed, false, "a frame with nothing new")
  }

  func testAPopupFadesOutWhenItsWordEndsAndTakesEveryTouchUntilThen() {
    let s = Screen()
    s.t.type("co")
    s.frame()
    s.t.type(" ")
    s.frame()
    XCTAssertEqual(s.controller.phase, .closing)
    XCTAssertEqual(s.vanished, 0)
    s.closing?()
    XCTAssertEqual(s.controller.phase, .gone)
    XCTAssertEqual(s.vanished, 1)
    XCTAssertEqual(s.t.posted, 0)
  }

  func testAListThatOpensWhileTheLastOneFadesIsNotTakenAwayWithIt() {
    let s = Screen()
    s.t.type("co")
    s.frame()
    s.t.type(" ")
    s.frame()
    let done = s.closing
    s.t.type("co")
    XCTAssertEqual(s.frame()?.enters, true)
    done?()
    XCTAssertEqual(s.controller.phase, .open)
    XCTAssertEqual(s.vanished, 0)
  }

  func testAStripStays600MillisBetweenTwoWordsAndTheNextListTakesItsPlace() throws {
    let s = Screen()
    s.stripStands = true
    s.t.type("co")
    XCTAssertEqual(s.frame()?.strip, true)
    s.t.type(" ")
    s.frame()
    XCTAssertEqual(s.controller.phase, .staying)
    XCTAssertEqual(s.list.row(at: 0)?.label, "console", "a chip that scrolls into view meanwhile")
    s.t.pass(599)
    s.t.type("co")
    let next = try XCTUnwrap(s.frame())
    XCTAssertEqual([next.opens, next.enters], [true, false], "another list with no motion")
    s.t.type(" ")
    s.frame()
    s.t.pass(599)
    XCTAssertEqual(s.controller.phase, .staying, "the time starts again")
    s.t.pass(1)
    XCTAssertEqual(s.controller.phase, .closing)
  }

  func testTheChipOfASnippetTakesThePlaceOfAStripInTheFrameItsListEnds() {
    let ends: [(String, (Screen) -> Void)] = [
      ("its word ends", { $0.t.type(" ") }), ("Escape", { _ = $0.list.key(.escape) }),
    ]
    for (how, end) in ends {
      let s = Screen()
      s.stripStands = true
      s.chipWaits = true
      s.t.type("co")
      s.frame()
      end(s)
      s.frame()
      XCTAssertEqual(s.controller.phase, .gone, how)
      XCTAssertEqual(s.vanished, 1, how)
      XCTAssertEqual(s.held, 0, how)
    }
    let staying = Screen()
    staying.stripStands = true
    staying.t.type("co")
    staying.frame()
    staying.t.type(" ")
    staying.frame()
    staying.chipWaits = true
    staying.frame()
    XCTAssertEqual(staying.controller.phase, .gone, "one that only stays")
    let popup = Screen()
    popup.chipWaits = true
    popup.t.type("co")
    popup.frame()
    popup.t.type(" ")
    popup.frame()
    XCTAssertEqual(popup.controller.phase, .closing, "a popup has a place of its own")
  }

  func testAStripLeavesAtOnceAfterEscapeOrABlur() {
    let ends: [(String, (Screen) -> Void)] = [
      ("Escape", { _ = $0.list.key(.escape) }),
      ("a blur", { $0.list.hide() }),
    ]
    for (name, end) in ends {
      let s = Screen()
      s.stripStands = true
      s.t.type("co")
      s.frame()
      end(s)
      s.frame()
      XCTAssertEqual(s.controller.phase, .closing, name)
    }
    // The same while it stays after its word.
    let stays = Screen()
    stays.stripStands = true
    stays.t.type("co")
    stays.frame()
    stays.t.type(" ")
    stays.frame()
    XCTAssertEqual(stays.controller.phase, .staying)
    stays.list.hide()
    stays.frame()
    XCTAssertEqual(stays.controller.phase, .closing)
    XCTAssertEqual(stays.t.posted, 0)
  }

  func testAStripClosesWithTheKeyboardItStandsOnAndAPopupStaysAPopup() {
    let s = Screen()
    s.stripStands = true
    s.t.type("co")
    s.frame()
    s.stripStands = false
    XCTAssertNil(s.frame())
    XCTAssertFalse(s.list.open)
    XCTAssertEqual(s.controller.phase, .closing)

    let popup = Screen()
    popup.t.type("co")
    popup.frame()
    popup.stripStands = true
    popup.t.type("n")
    XCTAssertEqual(popup.frame()?.strip, false, "the place never changes while it is open")
  }

  // The room over the keyboard is that of the new font at once, and a strip of the old one would cover the caret's line.
  func testAnotherFontGivesTheOpenListItsSizesAnewAndEndsAStripThatOnlyStays() throws {
    let s = Screen()
    s.stripStands = true
    s.t.type("co")
    s.frame()
    XCTAssertEqual(s.frame()?.opens, false)
    s.controller.fontChanged()
    let next = try XCTUnwrap(s.frame())
    XCTAssertTrue(next.opens)
    XCTAssertFalse(next.enters, "with no motion")
    XCTAssertEqual(s.frame()?.opens, false, "once")
    s.t.type(" ")
    s.frame()
    XCTAssertEqual(s.controller.phase, .staying)
    s.controller.fontChanged()
    XCTAssertEqual(s.controller.phase, .closing)
    s.t.type("co")
    XCTAssertEqual(s.frame()?.opens, true)
    XCTAssertEqual(s.frame()?.opens, false, "nothing is left of it")
    s.controller.fontChanged()
    s.t.type(" ")
    s.frame()
    XCTAssertEqual(s.controller.phase, .closing, "both in one frame")
  }

  // Both between two frames, so the word and its items are the ones of the popup.
  func testAStripThatTakesThePlaceOfAPopupIsAnotherList() throws {
    let s = Screen()
    s.t.type("co")
    s.frame()
    s.stripStands = true
    s.list.hide()
    s.list.show()
    let next = try XCTUnwrap(s.frame())
    XCTAssertEqual([next.strip, next.opens, next.fresh], [true, true, true])
    XCTAssertEqual(s.said, ["1 words", "1 words"], "VoiceOver hears of the new list")
  }

  func testAListWithNoRoomOrWithItsWordOutOfViewClosesSoNoKeyTakesAHiddenRow() {
    let hides: [(String, (Screen) -> Void)] = [
      ("no room", { $0.room = false }), ("out of view", { $0.inView = false }), ("no colors", { $0.look = nil }),
    ]
    for (name, hide) in hides {
      let s = Screen()
      s.t.type("co")
      s.frame()
      hide(s)
      s.frame()
      XCTAssertFalse(s.list.open, name)
      XCTAssertEqual(s.controller.phase, .closing, name)
      // One that never came on the screen has nothing to close.
      let never = Screen()
      hide(never)
      never.t.type("co")
      never.frame()
      XCTAssertFalse(never.list.open, name)
      XCTAssertEqual(never.controller.phase, .gone, name)
      XCTAssertNil(never.closing, name)
    }
  }

  func testAListOpenedByHandSaysAfter300MillisThatItLoadsThenThatNothingWasFound() {
    let s = Screen("", Self.provider)
    s.list.show()
    XCTAssertNil(s.frame())
    s.t.pass(299)
    XCTAssertNil(s.frame())
    s.t.framesAsked = 0
    s.t.pass(1)
    XCTAssertGreaterThan(s.t.framesAsked, 0, "a frame is asked for")
    XCTAssertEqual(s.frame()?.message, "Loading")
    s.t.answer()
    XCTAssertEqual(s.frame()?.message, "Nothing")
    XCTAssertEqual(s.list.key(.enter), .pass)
    XCTAssertNil(s.frame())
    XCTAssertEqual(s.said, ["Loading", "Nothing"])
  }

  func testTypingNeverSaysThatItLoadsOrThatNothingWasFound() {
    let s = Screen("", Self.provider)
    s.t.type("co")
    s.t.pass(400)
    XCTAssertNil(s.frame())
    s.t.answer()
    XCTAssertNil(s.frame())
    // A letter after it was asked for by hand, too.
    let asked = Screen("", Self.provider)
    asked.list.show()
    XCTAssertNil(asked.frame())
    asked.t.type("x")
    asked.t.pass(400)
    XCTAssertTrue(asked.list.open)
    XCTAssertNil(asked.frame())
  }

  func testTheListGoesBackToItsStartForOtherItemsAndNotForMoreOfThem() throws {
    let both = CompletionConfig(enabled: true, provider: true, display: .auto, labels: Self.labels)
    let s = Screen("cod cok ", both)
    s.t.type("co")
    XCTAssertEqual(s.frame()?.count, 2)
    s.answered("cozy")
    let more = try XCTUnwrap(s.frame())
    XCTAssertEqual(more.count, 3)
    XCTAssertEqual([more.fresh, more.opens], [false, false], "an answer that comes later adds below")
    s.t.type("z")
    let fewer = try XCTUnwrap(s.frame())
    XCTAssertEqual(fewer.count, 1)
    XCTAssertEqual([fewer.fresh, fewer.opens], [true, false])
  }

  func testAnEditOfTheAppInFrontOfTheWordKeepsTheList() {
    let s = Screen()
    s.t.type("co")
    s.frame()
    s.t.core.replace(0, 0, "x ")
    XCTAssertEqual(s.frame()?.opens, false)
  }

  func testAKeyBringsTheHighlightIntoViewAndAMouseLeavesTheListWhereItIs() throws {
    let s = Screen("", Self.provider)
    s.t.type("co")
    s.answered("coa", "cob", "coc")
    s.frame()
    s.controller.keyMoves()
    _ = s.list.key(.down)
    let key = try XCTUnwrap(s.frame())
    XCTAssertEqual(key.selected, 1)
    XCTAssertEqual([key.follow, key.fresh], [true, false])
    XCTAssertTrue(key.onlyHighlight, "the rows stay as they are")
    s.controller.hover(2)
    let mouse = try XCTUnwrap(s.frame())
    XCTAssertEqual(mouse.selected, 2)
    XCTAssertEqual([mouse.follow, mouse.changed], [false, true])
  }

  func testTheHighlightGoesAroundAllTheRowsOfADrawnListAndPagesByTheOnesThatShow() {
    let s = Screen("", Self.provider)
    s.t.type("co")
    s.t.pass(100)
    s.t.answer((0..<250).map { String(format: "co%03d", $0) })
    _ = s.list.key(.up)
    XCTAssertEqual(s.list.current.selected, 249)
    _ = s.list.key(.down)
    XCTAssertEqual(s.list.current.selected, 0)
    _ = s.list.key(.pageDown, page: 5)
    XCTAssertEqual(s.list.current.selected, 5)
    _ = s.list.key(.pageUp, page: 3)
    XCTAssertEqual(s.list.current.selected, 2)
    _ = s.list.key(.pageUp, page: 3)
    XCTAssertEqual(s.list.current.selected, 0)
    XCTAssertEqual([0, 99, 100, 249].map { s.list.row(at: $0)?.label }, ["co000", "co099", "co100", "co249"])
    XCTAssertNil(s.list.row(at: 250))
  }

  func testAStripHasNoHighlight() {
    let s = Screen()
    s.stripStands = true
    s.t.type("co")
    XCTAssertEqual(s.frame()?.selected, -1)
    s.controller.hover(0)
    s.list.highlight(0)
    XCTAssertEqual(s.frame()?.selected, -1)
  }

  func testATapTakesTheItemOfItsIdThoughALetterTookItsRowAway() throws {
    let s = Screen("", Self.provider)
    s.t.type("co")
    s.answered("coda", "config")
    let id = try XCTUnwrap(s.list.row(at: 1)).id
    s.t.type("d")
    XCTAssertEqual(s.frame()?.count, 1)
    XCTAssertTrue(s.list.accept(id: id))
    XCTAssertEqual(s.t.core.document.text(), "config")
    XCTAssertFalse(s.list.accept(id: id), "a second tap")
  }

  func testTheCountIsSaidOncePerListAndARowWhenAKeyMovesToIt() {
    let s = Screen("", Self.provider)
    s.t.type("co")
    s.answered("coal", "cob", "coc")
    s.frame()
    s.t.type("a")
    s.frame()
    XCTAssertEqual(s.said, ["3 words"], "a letter says nothing")
    s.t.call("deleteBackward", onScreen: false)
    s.frame()
    s.controller.keyMoves()
    _ = s.list.key(.down)
    s.frame()
    s.controller.hover(2)
    s.frame()
    XCTAssertEqual(s.said, ["3 words", "cob"], "a mouse says nothing")
    // The next list has the same count, and it is another one.
    s.t.type(" ")
    s.frame()
    s.t.type("co")
    s.answered("coal", "cob", "coc")
    s.frame()
    XCTAssertEqual(s.said, ["3 words", "cob", "3 words"])
  }

  func testRowsAreHighForAFingerAndLowForKeysAndAMouse() {
    let list: CompletionController = CompletionHarness("console ", Self.drawn).list
    XCTAssertTrue(list.byTouch, "a guess before the first key")
    list.onScreen = false
    XCTAssertFalse(list.byTouch)
    list.pointerDown(mouse: false)
    XCTAssertTrue(list.byTouch)
    list.onScreen = false
    XCTAssertFalse(list.byTouch, "keys after a finger")
    list.onScreen = true
    XCTAssertTrue(list.byTouch, "the keyboard on the screen")
    list.pointerDown(mouse: true)
    XCTAssertFalse(list.byTouch)
  }

  // A banner or Control Center takes the app's attention and gives it back in a moment.
  func testTheListOutlivesAMomentWithoutTheAppAndNotMore() {
    let s = Screen()
    s.t.type("co")
    s.frame()
    s.controller.appPauses()
    s.t.pass(400)
    s.controller.appReturns()
    s.t.pass(1000)
    XCTAssertNotNil(s.frame())
    s.controller.appPauses()
    s.t.pass(500)
    XCTAssertNil(s.frame())
    XCTAssertFalse(s.list.open)
    XCTAssertEqual(s.controller.phase, .closing)
  }

  // Off the window, or with the prop turned off.
  func testStoppedItLeavesNoTaskAndNothingOnTheScreen() {
    let s = Screen("", Self.provider)
    s.list.show()
    s.frame()
    s.t.pass(0)
    s.controller.appPauses()
    XCTAssertEqual(s.t.posted, 2, "it waits to say that it loads, and for the app")
    s.controller.stop()
    XCTAssertEqual(s.t.posted, 0)
    let strip = Screen()
    strip.stripStands = true
    strip.t.type("co")
    strip.frame()
    strip.t.type(" ")
    strip.frame()
    strip.controller.stop()
    XCTAssertEqual(strip.t.posted, 0)
    XCTAssertEqual(strip.controller.phase, .gone)
    XCTAssertEqual(strip.vanished, 1)
  }

  // The editor moved to another window with its list open.
  func testAListThatComesBackAfterItsViewWentIsSaidAgain() {
    let s = Screen()
    s.t.type("co")
    s.frame()
    s.controller.stop()
    XCTAssertEqual(s.frame()?.enters, true)
    XCTAssertEqual(s.said, ["1 words", "1 words"])
  }
}

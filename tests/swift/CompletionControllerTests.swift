import CoreGraphics
import XCTest

@testable import Codepad

@MainActor
final class CompletionControllerTests: XCTestCase {
  private let provider = CompletionConfig(enabled: true, builtIn: false, provider: true)
  private let both = CompletionConfig(enabled: true, provider: true)
  private let start = CGRect(x: 104, y: 10, width: 2, height: 20)

  func testAsksOnce100MillisAfterTheSecondLetterWithTheTextOfThatMoment() {
    let t = CompletionHarness("let ", provider)
    t.type("c")
    t.pass(500)
    XCTAssertEqual(t.asked, [])
    t.type("o")
    t.pass(99)
    XCTAssertEqual(t.asked, [])
    t.type("n")
    t.pass(1)
    XCTAssertEqual(t.requests.map(\.word), ["con"])
    XCTAssertEqual(t.requests.first?.range, TextRange(start: 4, end: 7))
    XCTAssertEqual(t.requests.first?.reason, .typing)
    XCTAssertEqual(t.textBefore, "let con")
    t.pass(1000)
    XCTAssertEqual(t.asked.count, 1)
  }

  func testNeverAsksForAWordThatEndedWithinThe100Millis() {
    let t = CompletionHarness("", provider)
    t.type("co ")
    t.pass(1000)
    XCTAssertEqual(t.asked, [])
  }

  // An app filters its items by the word, so letters behind the caret must not be in it.
  func testAsksWithTheLettersInFrontOfTheCaretAndTheRangeOfTheWholeWord() {
    let t = CompletionHarness("let Orders", provider)
    t.core.setSelection(anchor: 4, head: 4)
    t.type("fe")
    t.pass(100)
    XCTAssertEqual(t.requests.map(\.word), ["fe"])
    XCTAssertEqual(t.requests.first?.range, TextRange(start: 4, end: 12))
    XCTAssertEqual(t.textBefore, "let fe")
  }

  // A task left behind would call into an editor that is gone by then.
  func testLeavesNoTaskBehind() {
    let ends: [(String, (CompletionHarness) -> Void)] = [
      ("a space", { $0.type(" ") }),
      ("hide", { $0.list.hide() }),
      (
        "a caret elsewhere",
        {
          $0.core.setSelection(anchor: 0, head: 0)
          $0.list.flush()
        }
      ),
      ("off", { $0.list.configure(CompletionConfig()) }),
      ("close", { $0.list.close() }),
    ]
    for (name, end) in ends {
      let t = CompletionHarness("let ", provider)
      t.type("co")
      XCTAssertEqual(t.posted, 1, name)
      end(t)
      XCTAssertEqual(t.posted, 0, name)
    }
    let t = CompletionHarness("", provider)
    t.type("co do")
    XCTAssertEqual(t.posted, 1, "a newer request takes the place of the one before")
  }

  func testANewWordWaitsItsOwn100Millis() {
    let t = CompletionHarness("", provider)
    t.type("co")
    t.pass(60)
    t.type(" do")
    t.pass(99)
    XCTAssertEqual(t.asked, [])
    t.pass(1)
    XCTAssertEqual(t.requests.map(\.word), ["do"])
  }

  func testAsksInATaskOfItsOwnAfterATriggerCharacter() {
    var config = provider
    config.triggerCharacters = "."
    let t = CompletionHarness("a\napp", config)
    t.type(".")
    XCTAssertEqual(t.asked, [])
    t.pass(0)
    XCTAssertEqual(t.requests.map(\.reason), [.character])
    XCTAssertEqual(t.textBefore, "app.")
  }

  // Two keys can come before one frame when the main thread was busy.
  func testATriggerCharacterCountsThoughALetterFollowsInTheSameFrame() {
    var config = provider
    config.triggerCharacters = "."
    let t = CompletionHarness("app", config)
    t.call("insertText", ["."])
    t.call("insertText", ["f"])
    t.pass(100)
    XCTAssertEqual(t.requests.map(\.reason), [.character])
    XCTAssertEqual(t.requests.map(\.word), ["f"])
  }

  func testSaysOnceThatNobodyWaitsAndNeverAfterAnAnswer() {
    let t = CompletionHarness("", provider)
    t.type("co")
    t.pass(100)
    t.type("  ")
    XCTAssertEqual(t.asked.count, 2)
    XCTAssertEqual(t.asked.last, CompletionHarness.Asked.none)
    t.type("co")
    t.pass(100)
    t.answer("count")
    t.type(" ")
    XCTAssertEqual(t.asked.count, 3)
  }

  func testSendsAListOnlyWhenItChangedAndOnceMoreWhenItClosed() {
    let t = CompletionHarness("console ")
    t.type("c")
    XCTAssertNil(t.event())
    t.type("o")
    XCTAssertGreaterThan(t.framesAsked, 0)
    let list = t.event()
    XCTAssertEqual(list?.open, true)
    XCTAssertEqual(list?.labels, ["console"])
    XCTAssertEqual(list.map { [$0.total, $0.selected, $0.start, $0.end] }, [1, 0, 8, 10])
    XCTAssertNil(t.event())
    t.type(" ")
    let closed = t.event()
    XCTAssertEqual(closed?.open, false)
    XCTAssertEqual(closed?.rows, [])
    XCTAssertEqual(closed?.place, .zero)
    t.type("x y")
    XCTAssertNil(t.event())
  }

  func testSaysNothingAboutAListThatNeverOpened() {
    let t = CompletionHarness("", provider)
    t.type("co")
    XCTAssertNil(t.event())
    t.pass(100)
    t.answer()
    XCTAssertNil(t.event())
  }

  func testSendsTheSameRowsWhenOnlyThePlaceMovedAndNothingWhenItDidNot() {
    let t = CompletionHarness("console ")
    t.type("co")
    var expected = t.event()
    XCTAssertEqual(expected?.place, start, "the start of the word")
    t.origin = CGPoint(x: 40, y: -6)
    expected?.place = start.offsetBy(dx: 0, dy: -16)
    XCTAssertEqual(t.event(), expected)
    XCTAssertNil(t.event())
    t.origin = CGPoint(x: 40.04, y: -6.04)
    XCTAssertNil(t.event())
    // Slow steps add up to a move.
    t.origin = CGPoint(x: 40.04, y: -6.12)
    XCTAssertNotNil(t.event())
  }

  func testTheWordStaysInPlaceWhenALetterComesWithAFractionOfAPoint() {
    let t = CompletionHarness("console ")
    t.type("co")
    XCTAssertEqual(t.event()?.place, start)
    t.origin = CGPoint(x: 40.05, y: 9.95)
    t.type("n")
    XCTAssertEqual(t.event()?.place, start)
    t.origin = CGPoint(x: 41, y: 10)
    t.type("s")
    XCTAssertEqual(t.event()?.place, start.offsetBy(dx: 1, dy: 0))
  }

  func testKeepsTheLastPlaceWhileTheLineIsNotDrawn() {
    let t = CompletionHarness("console ")
    t.type("co")
    XCTAssertEqual(t.event()?.place, start)
    t.origin = nil
    XCTAssertNil(t.event())
    t.type("n")
    XCTAssertEqual(t.event()?.place, start)
  }

  func testReadsNoPlaceWithoutAnOpenListAndAListener() {
    let t = CompletionHarness("console ")
    t.type("c")
    _ = t.event()
    t.listens = false
    t.framesAsked = 0
    t.type("o")
    XCTAssertNil(t.event())
    XCTAssertEqual([t.placesRead, t.framesAsked], [0, 0])
    // One that comes later hears of the open list.
    t.listens = true
    XCTAssertEqual(t.event()?.open, true)
    t.type(" ")
    _ = t.event()
    t.placesRead = 0
    XCTAssertNil(t.event())
    XCTAssertEqual(t.placesRead, 0)
  }

  func testOpenedByHandItSaysThatTheProviderWorksThenThatNothingWasFound() {
    let t = CompletionHarness("", provider)
    t.list.show()
    XCTAssertEqual(t.event().map { [$0.open, $0.loading] }, [true, true])
    t.pass(0)
    t.answer()
    XCTAssertEqual(t.event().map { [$0.open, $0.loading, $0.total == 0] }, [true, false, true])
    XCTAssertEqual(t.list.key(.enter), .pass)
    XCTAssertEqual(t.event()?.open, false)
  }

  // A tap takes what was on the screen, though a letter came in since.
  func testAcceptsTheRowOfTheLastEvent() {
    let t = CompletionHarness("", provider)
    t.type("co")
    t.pass(100)
    t.answer("cod", "config", "count")
    XCTAssertEqual(t.event()?.labels, ["cod", "config", "count"])
    t.type("u")
    for outside in [3, -2] { XCTAssertFalse(t.list.accept(outside), "there is no row \(outside)") }
    XCTAssertTrue(t.list.accept(1))
    XCTAssertEqual(t.core.document.text(), "config")
    XCTAssertFalse(t.list.open)
  }

  // A key or a tap can come before the frame that would have synced the letter.
  func testAcceptSeesTheTextTypedSinceTheLastFrame() {
    let t = CompletionHarness("console ")
    t.type("co")
    _ = t.event()
    t.call("insertText", [" "])
    XCTAssertFalse(t.list.accept(-1))
    XCTAssertEqual(t.core.document.text(), "console co ")
  }

  func testHighlightsTheRowOfTheLastEventAndNothingOutsideIt() {
    let t = CompletionHarness("", provider)
    t.type("co")
    t.pass(100)
    t.answer("cod", "config", "conn")
    _ = t.event()
    t.type("n")
    t.list.select(2)
    XCTAssertEqual(t.event().map { [$0.selected, $0.total] }, [1, 2])
    t.list.select(40)
    XCTAssertNil(t.event())
    t.list.select(-1)
    XCTAssertEqual(t.event()?.selected, -1)
  }

  func testKeepsTheHighlightInsideThe100RowsAnAppGets() {
    let t = CompletionHarness("", provider)
    t.type("co")
    t.pass(100)
    t.answer((0..<250).map { "co\($0)" })
    XCTAssertEqual(t.event().map { [$0.total, $0.selected] }, [250, 0])
    XCTAssertEqual(t.list.key(.up), .handled)
    XCTAssertEqual(t.event().map { [$0.rows.count, $0.selected] }, [100, 99])
    _ = t.list.key(.down)
    XCTAssertEqual(t.event()?.selected, 0)
    for _ in 0..<13 { _ = t.list.key(.pageDown) }
    XCTAssertEqual(t.event()?.selected, 99)
  }

  func testEnterAcceptsFromAHardwareKeyboardAndNeverFromTheScreen() {
    let hardware = CompletionHarness("console ")
    hardware.type("co")
    XCTAssertEqual(hardware.list.key(.enter), .pass, "may be meant for the text")
    hardware.pass(75)
    XCTAssertEqual(hardware.list.key(.enter), .accept)
    // The same list with its first row highlighted, and an Enter of the keyboard on the screen.
    hardware.list.onScreen = true
    XCTAssertEqual(hardware.list.key(.enter), .pass)

    let screen = CompletionHarness("console ")
    screen.type("co", onScreen: true)
    screen.pass(75)
    XCTAssertEqual(screen.event()?.selected, -1)
    XCTAssertEqual(screen.list.key(.enter), .pass)
    XCTAssertEqual(screen.list.key(.tab), .accept)
  }

  // UIKit gives no sign that more calls follow, so whatever comes between them must not use up the letter.
  func testNothingBetweenALetterAndTheFrameUsesUpTheLetter() {
    let between: [(String, (CompletionHarness) -> Void)] = [
      ("a snapshot", { $0.list.afterSnapshot() }),
      ("an answer", { $0.list.answer(1, items: [], text: "", incomplete: false) }),
      ("a key", { _ = $0.list.key(.down) }),
      ("a caret call", { $0.core.setSelection(anchor: 10, head: 10) }),
      ("the end of a composition", { $0.call("unmarkText") }),
    ]
    for (name, call) in between {
      let t = CompletionHarness("console ")
      t.type("c")
      t.call("insertText", ["o"])
      call(t)
      XCTAssertEqual(t.event()?.labels, ["console"], name)
    }
  }

  // The keyboard selects the letter and deletes it, and a parse can land between the two.
  func testABackspaceThatSelectsFirstKeepsTheList() {
    let t = CompletionHarness("", provider)
    t.type("con")
    t.pass(100)
    t.answer("console", "color")
    XCTAssertEqual(t.event()?.labels, ["console"])
    t.call("setSelection", [[2, 3]])
    t.list.afterSnapshot()
    t.call("deleteBackward")
    XCTAssertEqual(t.event()?.labels, ["color", "console"])
    XCTAssertEqual(t.asked.count, 1, "the answer still counts")
  }

  // A sync there sees a selection, so the list would close and come back with the next letter.
  func testNothingSyncsBetweenTheTwoHalvesOfABackspace() {
    let between: [(String, (CompletionHarness) -> Void)] = [
      ("the answer", { $0.answer("color") }),
      ("an answer nobody waits for", { $0.list.answer(99, items: [], text: "", incomplete: false) }),
      ("no highlight", { $0.list.select(-1) }),
    ]
    for (name, call) in between {
      let t = CompletionHarness("console ", both)
      t.type("con")
      t.pass(100)
      XCTAssertEqual(t.event()?.labels, ["console"], name)
      t.call("setSelection", [[10, 11]])
      t.syncs = 0
      call(t)
      XCTAssertEqual(t.syncs, 0, name)
      t.call("deleteBackward")
      XCTAssertEqual(t.event()?.open, true, name)
    }
  }

  func testARequestDueBetweenTheTwoHalvesOfABackspaceGoesOutWithTheNextFrame() {
    let t = CompletionHarness("", provider)
    t.type("con")
    t.call("setSelection", [[2, 3]])
    t.pass(100, frame: false)
    XCTAssertEqual(t.asked, [])
    t.call("deleteBackward")
    XCTAssertNil(t.event())
    XCTAssertEqual(t.requests.map(\.word), ["co"])
  }

  func testAnAnswerNobodyWaitsForSyncsNothing() {
    let t = CompletionHarness("console ")
    t.type("co")
    t.syncs = 0
    t.list.answer(99, items: [], text: "", incomplete: false)
    XCTAssertEqual(t.syncs, 0)
  }

  // Some keyboards rewrite the last letter for each key, as the Korean one does.
  func testALetterRewrittenInOneFrameKeepsTheList() {
    let t = CompletionHarness("", provider)
    t.type("co")
    t.pass(100)
    t.answer("cod", "con")
    XCTAssertEqual(t.event()?.labels, ["cod", "con"])
    t.call("deleteBackward")
    t.call("insertText", ["o"])
    XCTAssertNil(t.event())
    XCTAssertEqual(t.asked.count, 1)
  }

  func testAnAutocorrectedWordOpensNothingWhicheverCallComesFirst() {
    let calls: [(Int, [(String, [Any])])] = [
      (1, [("replace", [[9, 12], "the"]), ("insertText", [" "])]),
      (2, [("insertText", [" "]), ("replace", [[9, 12], "the"]), ("setSelection", [[13, 13]])]),
      (1, [("replace", [[9, 12], "the"])]),
    ]
    for (syncs, order) in calls {
      // The caret stands behind the word, as after typing it with the prop off.
      let t = CompletionHarness("then the\nteh", CompletionConfig())
      t.list.configure(both)
      t.syncs = 0
      for (name, args) in order { t.call(name, args) }
      XCTAssertNil(t.event(), "\(order)")
      XCTAssertEqual(t.syncs, syncs, "\(order)")
      t.pass(200)
      XCTAssertEqual(t.asked, [], "\(order)")
    }
  }

  func testSyncsOncePerFrameAndNotForOneThatChangedNothing() {
    let t = CompletionHarness("console ")
    t.call("insertText", ["c"])
    XCTAssertEqual(t.syncs, 0)
    t.input(.text) {
      t.input(.text) { t.core.typeText("o") }
      t.list.flush()
      XCTAssertEqual(t.syncs, 1, "a letter counts before the next one, and nothing syncs inside a call")
    }
    _ = t.event()
    XCTAssertEqual(t.syncs, 2)
    _ = t.event()
    XCTAssertEqual(t.syncs, 2)
  }

  // Marked text is a script or an accent that is not finished, so nothing may open, accept or stay on the screen.
  func testMarkedTextClosesTheListAndKeepsItClosed() {
    let t = CompletionHarness("console ")
    t.type("co")
    _ = t.event()
    t.call("setMarkedText", ["n", [1, 0]])
    XCTAssertFalse(t.list.accept(-1), "not even before the next frame")
    XCTAssertEqual(t.event()?.open, false)
    t.list.show()
    XCTAssertNil(t.event())
    t.call("unmarkText")
    t.list.show()
    XCTAssertEqual(t.event()?.labels, ["console"])
  }

  func testAPasteOpensNothingWhateverTheKeyboardCallsNext() {
    let t = CompletionHarness("console ")
    t.input(.paste) { t.core.insertText("co", origin: .input) }
    t.call("unmarkText")
    XCTAssertNil(t.event())
    t.input(.paste) { t.core.insertText("n", origin: .input) }
    t.call("insertText", [""])
    XCTAssertNil(t.event())
    t.type("s")
    XCTAssertEqual(t.event()?.open, true)
  }

  func testALetterThenAPasteInOneFrameOpensNothing() {
    let t = CompletionHarness("console ")
    t.call("insertText", ["c"])
    t.input(.paste) { t.core.insertText("on", origin: .input) }
    XCTAssertNil(t.event())
  }

  // A blur between two calls of one group would open the list on an editor without the focus.
  func testHidingForgetsWhatWasTyped() {
    let hides: [(String, (CompletionHarness) -> Void)] = [
      (
        "between two calls",
        {
          $0.call("insertText", ["o"])
          $0.list.hide()
          $0.call("unmarkText")
        }
      ),
      (
        "during a call",
        { t in
          t.input(.text) {
            t.core.typeText("o")
            t.list.hide()
          }
        }
      ),
    ]
    for (name, hide) in hides {
      let t = CompletionHarness("console ")
      t.type("c")
      hide(t)
      XCTAssertNil(t.event(), name)
      XCTAssertFalse(t.list.open, name)
      t.type(" co")
      XCTAssertEqual(t.event()?.open, true, "\(name): the next word opens it again")
    }
  }

  func testATapElsewhereClosesTheList() {
    let t = CompletionHarness("console ")
    t.type("co")
    _ = t.event()
    t.core.setSelection(anchor: 3, head: 3)
    XCTAssertEqual(t.event()?.open, false)
  }

  func testDoesNothingAtAllWhileItIsOff() {
    let t = CompletionHarness("console ", CompletionConfig())
    t.type("co")
    t.list.afterSnapshot()
    t.list.show()
    t.list.hide()
    XCTAssertEqual(t.list.key(.enter), .pass)
    XCTAssertNil(t.event())
    XCTAssertEqual(t.syncs, 0)
    XCTAssertFalse(t.list.accept(-1))
  }

  func testTurnedOffWithAnOpenListAndARequestItEndsBoth() {
    let t = CompletionHarness("console ", both)
    t.type("co")
    t.pass(100)
    XCTAssertEqual(t.event()?.open, true)
    t.list.configure(CompletionConfig())
    XCTAssertEqual(t.event()?.open, false)
    XCTAssertEqual(t.asked.count, 2)
    XCTAssertEqual(t.asked.last, CompletionHarness.Asked.none)
  }

  // A strip has no highlight and leaves the arrows to the caret, so an app could mark nothing in a list that began as one.
  func testAnOpenListClosesWhenTheAppBeginsOrEndsToDrawItUntilTheNextLetter() {
    let strip = CompletionConfig(enabled: true, display: .strip)
    let own = CompletionConfig(enabled: true, display: .app)
    for (before, after) in [(strip, own), (own, strip)] {
      let t = CompletionHarness("console ", before)
      t.asStrip = true
      t.type("co")
      XCTAssertEqual(t.event()?.open, true)
      var texts = before
      texts.labels.empty = "Nothing"
      t.list.configure(texts)
      XCTAssertTrue(t.list.open, "other texts keep it")
      t.list.configure(after)
      XCTAssertEqual(t.event()?.open, false)
      t.type("n")
      XCTAssertEqual(t.event()?.open, true)
      XCTAssertEqual(t.list.current.strip, after.display == .strip)
      if after.display == .app {
        t.list.select(-1)
        XCTAssertEqual(t.event()?.selected, -1)
      }
    }
  }

  // The view that closes it is gone, and JavaScript with it.
  func testClosedItNeverCallsTheAppAgain() {
    let t = CompletionHarness("console ", both)
    t.type("co")
    t.pass(100)
    _ = t.event()
    t.type("n co")
    let sent = t.asked.count
    t.list.close()
    XCTAssertEqual(t.posted, 0)
    // One the queue had already taken out.
    t.lastTask?()
    t.list.answer(1, items: [], text: "", incomplete: false)
    t.list.touch()
    t.list.afterSnapshot()
    t.list.show()
    t.list.select(0)
    XCTAssertFalse(t.list.accept(-1))
    t.type("n")
    XCTAssertNil(t.event())
    XCTAssertEqual(t.asked.count, sent)
  }
}

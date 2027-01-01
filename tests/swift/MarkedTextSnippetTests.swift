import Foundation
import XCTest

@testable import Codepad

/// A keyboard in the linked stops of a snippet, whose copies in front of the caret wait for the end of a composed word.
@MainActor
final class MarkedTextSnippetTests: XCTestCase {
  private static let call = "f(${1:aa}, $1, ${2:b}); // and a note"
  private let called = "f(aa, aa, b); // and a note"

  /// The second copy of the first stop is selected.
  private func inCopy(_ snippet: String = call, _ stop: String = "aa") -> SnippetHarness {
    let s = SnippetHarness(snippet)
    s.select(stop, 2)
    XCTAssertTrue(s.core.snippets.state.active)
    s.forget()
    return s
  }

  func testAComposedWordGoesIntoTheCopyInFrontWhenItEnds() {
    let s = inCopy()
    for word in ["c", "co", "count"] { s.mark(word) }
    XCTAssertEqual(s.text, "f(aa, count, b); // and a note")
    XCTAssertEqual(s.session.marked, TextRange(start: 6, end: 11))
    s.session.unmarkText()
    XCTAssertEqual(s.text, "f(count, count, b); // and a note")
    XCTAssertEqual(s.caret, 14, "behind the word")
    XCTAssertEqual(s.text, s.rebuilt(called))
  }

  func testAWordThatIsCommittedHasItsCaretBehindIt() {
    for (word, caret) in [("count", 14), ("a", 6), ("\u{4F60}\u{597D}", 8)] {
      let s = inCopy()
      s.mark("x")
      s.session.insertText(word)
      XCTAssertEqual(s.text, "f(\(word), \(word), b); // and a note")
      XCTAssertEqual(s.caret, caret, word)
      XCTAssertNil(s.session.marked)
    }
  }

  // A keyboard that takes its marked text back to nothing ends the word with it.
  func testAMarkedTextThatIsTakenBackLeavesTheCaretInItsStop() {
    let s = inCopy()
    s.mark("xy")
    s.mark("")
    XCTAssertEqual(s.text, "f(, , b); // and a note")
    XCTAssertEqual(s.caret, 4)
    let deleted = inCopy()
    deleted.mark("x")
    deleted.session.deleteBackward()
    XCTAssertEqual(deleted.text, "f(, , b); // and a note")
    XCTAssertEqual(deleted.caret, 4)
    deleted.session.insertText("q")
    XCTAssertEqual(deleted.text, "f(q, q, b); // and a note")
    XCTAssertEqual(deleted.caret, 6)
  }

  // Autocorrect, a pick from the keyboard's row and dictation replace a range they worked out before.
  func testAWordReplacedByItsPlaceHasItsCaretBehindIt() {
    let s = inCopy()
    for letter in ["t", "e", "h"] { s.session.insertText(letter) }
    XCTAssertEqual(s.text, "f(teh, teh, b); // and a note")
    XCTAssertEqual(s.caret, 10)
    s.session.replace(TextRange(start: 7, end: 10), with: "there")
    XCTAssertEqual(s.text, "f(there, there, b); // and a note")
    XCTAssertEqual(s.caret, 14)
    s.session.insertText(" ")
    XCTAssertEqual(s.text, "f(there , there , b); // and a note")
    XCTAssertEqual(s.text, s.rebuilt(called))
  }

  func testAReplacedMarkedWordLandsInTheStopAndNotBesideIt() {
    let s = inCopy()
    for word in ["w", "wr", "wro"] { s.mark(word) }
    s.session.replace(TextRange(start: 6, end: 9), with: "world")
    XCTAssertEqual(s.text, "f(world, world, b); // and a note")
    XCTAssertEqual(s.caret, 14)
    XCTAssertNil(s.session.marked)
    XCTAssertEqual(s.text, s.rebuilt(called))
  }

  // Korean takes the last syllable back and puts the next one in, with no marked text.
  func testADeleteAndAnInsertForEachSyllableStayInTheStop() {
    let s = inCopy()
    for (i, syllable) in ["\u{314E}", "\u{D558}", "\u{D55C}"].enumerated() {
      if i > 0 {
        let caret = s.caret
        s.session.setSelection(Selection(anchor: caret - 1, head: caret))
        s.session.deleteBackward()
      }
      s.session.insertText(syllable)
      XCTAssertEqual(s.text, "f(\(syllable), \(syllable), b); // and a note")
      XCTAssertEqual(s.caret, 6)
      XCTAssertFalse(s.session.takeMoved(), "the keyboard would begin another syllable")
    }
  }

  func testBackspaceLeavesTheCaretOfTheCore() {
    let s = inCopy("f(${1:abcd}, $1, ${2:b})", "abcd")
    s.put(at: 10)
    s.session.deleteBackward()
    XCTAssertEqual(s.text, "f(acd, acd, b)")
    XCTAssertEqual(s.caret, 8)
    // As the keyboard of the system does it.
    s.session.setSelection(Selection(anchor: 7, head: 8))
    s.session.deleteBackward()
    XCTAssertEqual(s.text, "f(cd, cd, b)")
    XCTAssertEqual(s.caret, 6)
    s.session.insertText("x")
    XCTAssertEqual(s.text, "f(xcd, xcd, b)")
    XCTAssertEqual(s.caret, 8)
  }

  func testBackspaceBesideAMarkedWordDeletesInTheStop() {
    let s = inCopy("f(${1:abcd}, $1, ${2:b})", "abcd")
    s.put(at: 10)
    s.mark("x")
    XCTAssertEqual(s.text, "f(abcd, abxcd, b)")
    s.core.setSelection(anchor: 9, head: 9)
    s.session.deleteBackward()
    XCTAssertEqual(s.text, "f(bxcd, bxcd, b)")
    XCTAssertEqual(s.caret, 8)
  }

  // The keyboard of the system selects the letter it deletes first, in marked text too.
  func testBackspaceOnASelectedLetterOfTheMarkedWordDeletesThatOne() {
    let s = inCopy()
    s.mark("count")
    s.session.setSelection(Selection(anchor: 10, head: 11))
    XCTAssertEqual(s.marked, "count")
    s.session.deleteBackward()
    XCTAssertEqual(s.text, "f(coun, coun, b); // and a note")
    XCTAssertEqual(s.before(4), "coun")
    XCTAssertEqual(s.caret, 12)
  }

  func testAWordInTheFirstStopChangesTheCopiesBehindItWithEachLetter() {
    let s = SnippetHarness(Self.call)
    for word in ["r", "ro", "row"] {
      s.mark(word)
      XCTAssertEqual(s.text, "f(\(word), \(word), b); // and a note")
      XCTAssertEqual(s.session.marked, TextRange(start: 2, end: 2 + word.utf16.count))
      XCTAssertEqual(s.caret, 2 + word.utf16.count)
    }
    s.session.unmarkText()
    XCTAssertFalse(s.session.takeMoved(), "nothing in front of it moved")
    s.session.insertText("s")
    XCTAssertEqual(s.text, "f(rows, rows, b); // and a note")
    XCTAssertEqual(s.caret, 6)
  }

  // A tap, a key or an edit of the app ends the word in the core. The keyboard does not know it and goes on with it.
  func testAWordThatGoesOnAfterItsStepEndedStaysOnePiece() {
    let code = "function ${1:aa}() {\n  one;\n  two;\n  three;\n  return $1;\n}"
    func text(_ name: String) -> String {
      code.replacingOccurrences(of: "${1:aa}", with: name).replacingOccurrences(of: "$1", with: name)
    }
    let ends: [(String, (SnippetHarness) -> Void)] = [
      ("a tap where the caret is", { s in
        let at = s.caret
        let copies = s.session.endStep()
        s.put(at: copies.moved(at))
      }),
      ("an edit of the app elsewhere", { s in
        let at = s.text.range(of: "two")!.lowerBound.utf16Offset(in: s.text)
        let copies = s.session.endStep()
        s.core.replace(copies.moved(at), copies.moved(at + 3), "two")
      }),
    ]
    for (how, end) in ends {
      let s = SnippetHarness(code)
      s.select("aa", 2)
      s.forget()
      s.mark("c")
      s.mark("co")
      end(s)
      XCTAssertEqual(s.text, text("co"), "\(how): both have it")
      XCTAssertEqual(s.marked, "co", "\(how): the mark moved along")
      XCTAssertEqual(s.hits, 0, how)
      for word in ["cou", "coun", "count", "counts"] {
        s.mark(word)
        // A caret one letter off after each of them is repaired by some ways to commit, so the end alone tells nothing.
        let end = s.text.range(of: word, options: .backwards)!.upperBound.utf16Offset(in: s.text)
        XCTAssertEqual(s.caret, end, "\(how): behind \(word)")
        XCTAssertEqual(s.before(word.utf16.count), word, "\(how): what the keyboard reads")
        XCTAssertEqual(s.session.marked, TextRange(start: end - word.utf16.count, end: end), "\(how): the mark")
      }
      s.session.insertText("counts")
      XCTAssertEqual(s.before(6), "counts", how)
      s.session.insertText("Q")
      XCTAssertEqual(s.text, text("countsQ"), how)
      XCTAssertEqual(s.before(7), "countsQ", how)
      XCTAssertEqual(s.text, s.rebuilt(text("aa")), how)
    }
  }

  func testABackspaceInAWordWhoseStepEndedOpensItAgain() {
    let s = inCopy()
    s.mark("coun")
    _ = s.session.endStep()
    XCTAssertEqual(s.text, "f(coun, coun, b); // and a note")
    s.session.deleteBackward()
    XCTAssertEqual(s.text, "f(coun, cou, b); // and a note", "the copy in front waits again")
    XCTAssertEqual(s.marked, "cou")
    XCTAssertEqual(s.before(3), "cou")
    s.session.unmarkText()
    XCTAssertEqual(s.text, "f(cou, cou, b); // and a note")
    XCTAssertEqual(s.before(3), "cou")
  }

  func testASelectionOutsideOfTheMarkedWordMeansTheTextBeforeItsCopies() {
    let s = inCopy()
    s.mark("count")
    let note = s.text.range(of: "note")!.lowerBound.utf16Offset(in: s.text)
    s.session.setSelection(Selection(anchor: note, head: note + 4))
    XCTAssertEqual(s.text, "f(count, count, b); // and a note")
    XCTAssertEqual(s.core.document.text(s.core.selection.min, s.core.selection.max), "note")
    XCTAssertNil(s.session.marked)
  }

  func testAnOffsetInACopyThatGetsShorterStaysInIt() {
    let s = inCopy("f(${1:word}, $1, ${2:b})", "word")
    s.mark("ab")
    let copies = s.session.endStep()
    XCTAssertEqual(s.text, "f(ab, ab, b)")
    XCTAssertEqual([2, 3, 5, 6, 7].map { copies.moved($0) }, [2, 3, 4, 4, 5])
  }

  // Such as one from a listener. The copies go in with it, and the change counts from the text without them.
  func testAnEditRightBehindTheWordThatComesWithoutAWarningLeavesTheMark() {
    let s = inCopy()
    s.mark("count")
    s.core.replace(12, 13, "_")
    XCTAssertEqual(s.text, "f(count, count,_b); // and a note")
    XCTAssertEqual(s.marked, "count")
    XCTAssertEqual(s.hits, 0)
  }

  // The system can hold a position over a call that writes the copies, and count from it with the next one.
  func testAPositionFromBeforeTheCopiesIsStillAtItsLetter() {
    let s = inCopy()
    s.mark("count")
    let stamp = s.session.stamp
    let note = s.text.range(of: "note")!.lowerBound.utf16Offset(in: s.text)
    s.session.unmarkText()
    XCTAssertEqual(s.session.now(note, since: stamp), note + 3)
    XCTAssertEqual(s.session.now(6, since: stamp), 9, "where the word begins")
    XCTAssertEqual(s.session.now(note, since: s.session.stamp), note, "one that is new")
    // A plain letter writes them at once, and the keyboard knows only of its own.
    let before = (s.caret, s.session.stamp)
    s.session.insertText("s")
    XCTAssertEqual(s.session.now(before.0, since: before.1), s.caret - 1)
  }

  // A tap ends the step of a word after other letters, whose copies the keyboard does not know either.
  func testTheCopiesOfAWordATapEndedMoveAPlaceOnce() {
    let s = inCopy()
    s.session.insertText("q")
    s.mark("count")
    let stamp = s.session.stamp
    let note = s.text.range(of: "note")!.lowerBound.utf16Offset(in: s.text)
    _ = s.session.endStep()
    XCTAssertEqual(s.text, "f(qcount, qcount, b); // and a note")
    XCTAssertEqual(s.session.now(note, since: stamp), note + 5)
  }

  // In the first stop the word grows past the place its copies had.
  func testAWordThatGrewIsReplacedAsAWhole() {
    let s = SnippetHarness("f(${1:x}, $1);")
    let stamp = s.session.stamp
    for letter in "counter" { s.session.insertText(String(letter)) }
    XCTAssertEqual(s.text, "f(counter, counter);")
    let word = [2, 9].map { s.session.now($0, since: stamp) }
    s.session.replace(TextRange(start: word[0], end: word[1]), with: "counters")
    XCTAssertEqual(s.text, "f(counters, counters);")
    XCTAssertEqual(s.caret, 10)
  }

  // It counts from the text it read once and from its own edits, and never hears of the copies.
  func testPlacesAKeyboardCountsByItselfAreRightInEveryStop() {
    var seed: UInt64 = 11
    func random(_ below: Int) -> Int {
      seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
      return Int(seed >> 33) % below
    }
    let words = ["", "a", "bc", "def", "ghijklm"]
    for snippet in ["f(${1:x}, $1); // $1", "${1:abc}$1$1", "<$1>${1:a longer text}<$1>"] {
      for stop in 0..<3 {
        for run in 0..<60 {
          let s = SnippetHarness(snippet)
          let range = s.core.snippets.stops[stop].range
          s.core.setSelection(anchor: range.start, head: range.end)
          let stamp = s.session.stamp
          var own = Array(s.core.document.text(range.start, range.end).utf16)
          var selected = 0..<own.count
          var marks = false
          func place(_ offset: Int) -> Int { s.session.now(range.start + offset, since: stamp) }
          func put(_ text: String, _ over: Range<Int>) {
            own.replaceSubrange(over, with: Array(text.utf16))
            selected = over.lowerBound + text.utf16.count..<over.lowerBound + text.utf16.count
          }
          for step in 0..<12 {
            let at = "\(snippet) stop \(stop) run \(run) step \(step)"
            let text = words[random(words.count)]
            switch random(marks ? 2 : 5) {
            case 0:
              let over = marks ? s.session.marked.map { $0.length } ?? 0 : selected.count
              let start = selected.upperBound - over
              s.mark(text)
              put(text, start..<selected.upperBound)
              marks = !text.isEmpty
            case 1:
              s.session.unmarkText()
              marks = false
            case 2:
              s.session.insertText(text)
              put(text, selected)
            case 3:
              if selected.isEmpty && selected.lowerBound == 0 { continue }
              s.session.deleteBackward()
              put("", selected.isEmpty ? selected.lowerBound - 1..<selected.lowerBound : selected)
            default:
              let a = random(own.count + 1)
              let b = a + random(own.count - a + 1)
              if random(2) == 0 {
                s.session.replace(TextRange(start: place(a), end: place(b)), with: text)
                put(text, a..<b)
              } else {
                s.session.setSelection(Selection(anchor: place(a), head: place(b)))
                selected = a..<b
              }
            }
            let now = s.core.snippets.state
            guard now.active else { return XCTFail("\(at) ended the snippet") }
            let found = s.core.document.text(now.range.start, now.range.end)
            XCTAssertEqual(found, String(decoding: own, as: UTF16.self), at)
            XCTAssertEqual(
              [s.core.selection.min, s.core.selection.max],
              [now.range.start + selected.lowerBound, now.range.start + selected.upperBound], at)
            XCTAssertEqual([place(0), place(own.count)], [now.range.start, now.range.end], at)
          }
        }
      }
    }
  }

  func testTheLogOfMovesStaysSmall() {
    let s = SnippetHarness("${1:a}" + String(repeating: " $1", count: 100))
    s.put(at: s.core.snippets.stops[100].range.end)
    let old = s.session.stamp
    for _ in 0..<100 { s.session.insertText("b") }
    XCTAssertEqual(s.session.stamp - old, 100 * 100)
    let before = (s.caret, s.session.stamp)
    s.session.insertText("b")
    XCTAssertEqual(s.session.now(before.0, since: before.1), s.caret - 1)
    s.session.reset()
    XCTAssertEqual(s.session.stamp - old, 101 * 100, "a position from before it is no new one")
  }

  func testLettersInARowUndoTogether() {
    for snippet in ["${1:a} $1 $1", nil] as [String?] {
      let s = SnippetHarness(snippet ?? "x")
      if snippet != nil { s.select("a", 2) } else { s.core.snippets.end() }
      for letter in ["q", "r", "s", "t"] { s.session.insertText(letter) }
      let first = snippet == nil ? "x" : "q q q"
      s.core.undo()
      XCTAssertEqual(s.text, first, "a letter typed over a selection is a step of its own")
      for letter in ["u", "v"] { s.session.insertText(letter) }
      s.session.deleteBackward()
      s.session.deleteBackward()
      s.core.undo()
      XCTAssertEqual(s.text, snippet == nil ? "xuv" : "quv quv quv")
    }
  }

  // The keyboard takes both halves for its own letter, and its next places count from the text with them.
  func testAPairAroundASelectionMovesNoPlaceOfTheKeyboard() {
    let core = EditorCore("one two")
    core.setSelection(anchor: 0, head: 3)
    let session = MarkedTextSession(core: core)
    let stamp = session.stamp
    session.insertText("(")
    XCTAssertEqual(core.document.text(), "(one) two")
    XCTAssertEqual(session.now(6, since: stamp), 6)
  }

  // Both halves of the pair are what was typed, and the copies are not.
  func testABracketAroundASelectedStopMovesNoPlaceOfTheKeyboard() {
    for snippet in ["f(${1:aaa}, ${2:b})", "f(${1:aaa}, $1)"] {
      let s = SnippetHarness(snippet)
      s.core.settings.autoCloseBrackets = true
      let stamp = s.session.stamp
      s.session.insertText("(")
      XCTAssertEqual(s.text.prefix(9), "f((aaa), ")
      XCTAssertEqual([2, 3, 5].map { s.session.now($0, since: stamp) }, [2, 3, 5], snippet)
    }
  }

  // The caret goes back into the pair before the copy is written.
  func testAPairInAStopThatTouchesItsCopyLeavesTheCopyBehindTheCaret() {
    let s = SnippetHarness("${1:word}$1;")
    s.core.settings.autoCloseBrackets = true
    s.session.deleteBackward()
    XCTAssertEqual(s.text, ";")
    let stamp = s.session.stamp
    s.session.insertText("(")
    XCTAssertEqual(s.text, "()();")
    XCTAssertEqual(s.caret, 1)
    XCTAssertEqual(s.session.now(2, since: stamp), 2, "behind the pair that was typed")
  }

  func testALetterTheAppDeletesInFrontOfTheCaretStaysInFrontOfTheNextOne() {
    let s = SnippetHarness("f(${1:aa}, $1)")
    let stamp = s.session.stamp
    s.session.insertText("x")
    s.core.replace(2, 3, "")
    s.session.insertText("y")
    XCTAssertEqual(s.text, "f(y, y)")
    XCTAssertEqual([3, 4].map { s.session.now($0, since: stamp) }, [2, 3], "the keyboard has xy there")
  }

  // It changes the text in the middle of two calls, and the places behind it count from before it.
  func testAnEditOfTheAppBetweenTwoCallsMovesThePlacesBehindIt() {
    let s = inCopy()
    let stamp = s.session.stamp
    for letter in ["c", "o"] { s.session.insertText(letter) }
    s.core.replace(0, 0, "// ")
    let word = [6, 8].map { s.session.now($0, since: stamp) }
    s.session.replace(TextRange(start: word[0], end: word[1]), with: "total")
    XCTAssertEqual(s.text, "// f(total, total, b); // and a note")
    XCTAssertEqual(s.before(5), "total")
  }

  // The keyboard took its marked text back, and the app types where it was.
  func testTheNextMarkedTextIsWhereTheCaretIsAfterAnEditOfTheApp() {
    for snippet in ["${1:a} $1", "x"] {
      let s = SnippetHarness(snippet)
      s.mark("k")
      s.mark("")
      XCTAssertNil(s.session.marked)
      s.core.insertText("app")
      s.mark("n")
      XCTAssertEqual(s.before(4), "appn", snippet)
      XCTAssertEqual(s.marked, "n", snippet)
    }
  }

  func testTheKeyboardHearsOfTheMovedTextOnceItsWordIsOver() {
    let s = inCopy()
    s.mark("count")
    XCTAssertFalse(s.session.takeMoved())
    s.session.unmarkText()
    XCTAssertTrue(s.session.takeMoved())
    XCTAssertFalse(s.session.takeMoved(), "once")
    s.session.replace(TextRange(start: s.caret - 5, end: s.caret), with: "row")
    XCTAssertTrue(s.session.takeMoved())
  }

  // `${1:Name}Props`, where a correction sends the whole word for a letter typed at the end of the stop.
  func testALetterAtTheEdgeOfAStopGoesWhereTheCaretIs() {
    func typed(_ text: String) -> SnippetHarness {
      let s = SnippetHarness("type ${1:Name}Props = $1;")
      s.put(at: 9)
      s.session.replace(TextRange(start: 5, end: 14), with: text)
      return s
    }
    XCTAssertEqual(typed("NamePProps").text, "type NamePProps = NameP;")
    XCTAssertEqual(typed("NamesProps").text, "type NamesProps = Names;")
    let twice = SnippetHarness("type ${1:See}erProps = $1;")
    twice.put(at: 8)
    twice.session.replace(TextRange(start: 5, end: 15), with: "SeerProps")
    XCTAssertEqual(twice.text, "type SeerProps = Se;", "the letter in front of the caret goes")
  }

  // An edit that comes with the keyboard's own can hit the text it goes on with.
  func testAnEditInTheMiddleOfTheMarkedTextEndsIt() {
    let core = EditorCore("x  end")
    core.setSelection(anchor: 2, head: 2)
    let session = MarkedTextSession(core: core)
    session.setMarkedText("ab", selectedRange: NSRange(location: 2, length: 0))
    core.onChange = { [unowned core] change, _ in
      if change.inserted == "c" { core.replace(3, 3, "#") }
      if change.inserted == "d" { core.replace(0, 1, "") }
    }
    session.setMarkedText("abd", selectedRange: NSRange(location: 3, length: 0))
    XCTAssertEqual(session.marked, TextRange(start: 1, end: 4), "one in front of it moves it")
    XCTAssertEqual(core.selection, Selection(anchor: 4, head: 4))
    XCTAssertFalse(session.takeLost())
    session.setMarkedText("abdc", selectedRange: NSRange(location: 4, length: 0))
    XCTAssertEqual(core.document.text(), " ab#dc end")
    XCTAssertNil(session.marked)
    XCTAssertTrue(session.takeLost(), "its text is not the editor's any more")
    XCTAssertFalse(session.takeLost(), "once")
  }

  func testALostFocusWritesTheCopiesThatWait() {
    let s = inCopy()
    s.mark("count")
    s.session.reset()
    XCTAssertEqual(s.text, "f(count, count, b); // and a note")
    XCTAssertEqual(s.caret, 14)
    XCTAssertEqual(s.text, s.rebuilt(called))
    XCTAssertFalse(s.session.takeMoved())
  }

  func testAWordWithCopiesIsOneTextForTheApp() {
    let s = inCopy()
    s.session.insertText("q")
    XCTAssertEqual(s.texts, ["f(q, q, b); // and a note"])
    XCTAssertEqual(s.changes.count, 2)
    s.forget()
    s.mark("count")
    XCTAssertEqual(s.texts.count, 1)
    s.forget()
    s.session.insertText("row")
    XCTAssertEqual(s.texts, ["f(qrow, qrow, b); // and a note"], "the word and its copy")
    s.forget()
    s.session.unmarkText()
    XCTAssertEqual(s.texts, [], "nothing changed")
  }

  // What keyboards sent, played where the text of the session is the later of two linked stops.
  func testEveryRecordedSessionWorksInALaterCopy() throws {
    let files = try FileManager.default.contentsOfDirectory(atPath: Recordings.dir.path)
    var played = 0
    for file in files.sorted() where file.hasSuffix(".json") {
      for (i, session) in try Recordings.sessions(file).enumerated() {
        play(session, "\(file) session \(i + 1)")
        played += 1
      }
    }
    XCTAssertGreaterThanOrEqual(played, 6)
  }

  private func play(_ session: [String: Any], _ label: String) {
    guard let initial = session["initial"] as? [String: Any], let stop = initial["text"] as? String,
      let sel = initial["selection"] as? [Int]
    else { return XCTFail("\(label): bad initial state") }
    let escaped = stop.replacingOccurrences(of: #"([\\$}])"#, with: #"\\$1"#, options: .regularExpression)
    let s = SnippetHarness("${1:\(escaped)}\n$1\n${2:b}")
    s.core.settings = EditorSettings()
    let length = stop.utf16.count + 1
    s.core.setSelection(anchor: length + sel[0], head: length + sel[1])
    for (i, step) in (session["steps"] as? [[String: Any]] ?? []).enumerated() {
      let call = step["call"] as? String ?? ""
      var args = step["args"] as? [Any] ?? []
      let at = "\(label) step \(i + 1) (\(call))"
      // The offsets a keyboard has now count from where the later copy begins.
      let start = s.core.snippets.state.range.start
      if let range = args.first as? [Int] { args[0] = range.map { $0 + start } }
      XCTAssertTrue(Recordings.run(call, args, on: s.session), at)
      XCTAssertTrue(s.core.snippets.state.active, "\(at) ended the snippet")
      let now = s.core.snippets.state.range
      guard let after = step["after"] as? [String: Any] else { continue }
      if let v = after["sel"] as? [Int] {
        XCTAssertEqual(s.core.selection, Selection(anchor: v[0] + now.start, head: v[1] + now.start), "\(at) selection")
      }
      let marked = (after["marked"] as? [Int]).map { TextRange(start: $0[0] + now.start, end: $0[1] + now.start) }
      XCTAssertEqual(s.session.marked, marked, "\(at) marked")
      if let v = after["len"] as? Int { XCTAssertEqual(now.length, v, "\(at) length") }
      let text = s.core.document.text(now.start, now.end)
      if let v = after["text"] as? String { XCTAssertEqual(text, v, "\(at) text") }
      // The copy in front waits for the end of a word.
      if marked == nil { XCTAssertEqual(s.text, "\(text)\n\(text)\nb", "\(at) copies") }
    }
  }
}

import UIKit
import XCTest

@testable import Codepad

/// A page-mode editor under avoidKeyboard in a UIScrollView, with keyboard tops injected through the tracker's path.
@MainActor
final class PageKeyboardTests: XCTestCase {
  private let text = (0..<60).map { "line \($0)" }.joined(separator: "\n")

  // The editor 300 pt wide and 1600 pt tall between spacers of above and below pt, in a 300 by 600 page.
  private func page(
    above: CGFloat = 0, below: CGFloat = 1000, sideways: Bool = false, nested: Bool = false,
    scroller: UIScrollView = UIScrollView()
  ) -> (UIScrollView, CodeEditorView) {
    let editor = launch(width: 300, height: 600)
    let window = editor.window!
    let page = scroller
    page.frame = CGRect(x: 0, y: 0, width: 300, height: 600)
    // The window can run past the screen, whose safe area would inset the page.
    page.contentInsetAdjustmentBehavior = .never
    let controller = UIViewController()
    // Nested: the page 300 pt down a 300 by 600 outer scroller, scrolled to show it at the top.
    if nested {
      let outer = UIScrollView(frame: CGRect(x: 0, y: 0, width: 300, height: 600))
      outer.contentInsetAdjustmentBehavior = .never
      outer.contentSize = CGSize(width: 300, height: 1500)
      page.frame.origin.y = 300
      outer.addSubview(page)
      outer.contentOffset.y = 300
      controller.view = outer
    } else {
      controller.view = page
    }
    window.rootViewController = controller
    var holder: UIView = page
    if sideways {
      let row = UIScrollView(frame: CGRect(x: 0, y: above, width: 300, height: 1600))
      row.contentSize = CGSize(width: 600, height: 1600)
      page.addSubview(row)
      holder = row
    }
    editor.frame = CGRect(x: 0, y: sideways ? 0 : above, width: 300, height: 1600)
    holder.addSubview(editor)
    page.contentSize = CGSize(width: 300, height: above + 1600 + below)
    window.layoutIfNeeded()
    editor.setScrollEnabled(false)
    editor.setAvoidKeyboard(true)
    editor.setInitialText(text)
    draw(editor)
    return (page, editor)
  }

  // The caret row's window top and bottom in points, from the last published frame.
  private func caretRow(_ editor: CodeEditorView) -> (top: CGFloat, bottom: CGFloat) {
    guard let caret = editor.latestFrame.caret else {
      XCTFail("no caret in the frame")
      return (0, 0)
    }
    let top = editor.convert(CGPoint(x: 0, y: caret.minY + editor.contentOffset.y), to: nil).y
    let bottom = editor.convert(CGPoint(x: 0, y: caret.maxY + editor.contentOffset.y), to: nil).y
    return (top, bottom)
  }

  // Puts the caret on the line whose row ends about 150 pt above the page's bottom, and draws.
  private func caretLow(_ page: UIScrollView, _ editor: CodeEditorView) {
    editor.core.setSelection(anchor: 0, head: 0)
    draw(editor)
    let row = caretRow(editor)
    let pageBottom = page.convert(page.bounds, to: nil).maxY
    let line = Int((pageBottom - 150 - row.top) / (row.bottom - row.top))
    let offset = (text as NSString).range(of: "line \(line)\n").location
    editor.core.setSelection(anchor: offset, head: offset)
    draw(editor)
  }

  func testAKeyboardOverTheCaretScrollsThePageUntilTheRowClearsIt() {
    let (page, editor) = page()
    editor.focus()
    caretLow(page, editor)
    let row = caretRow(editor)
    let keyboard = (row.bottom - 100).rounded()
    editor.applyKeyboardTop(keyboard)
    let after = caretRow(editor).bottom
    XCTAssertLessThanOrEqual(after, keyboard + 0.5)
    XCTAssertGreaterThan(after, keyboard - (row.bottom - row.top))
    XCTAssertGreaterThan(page.contentOffset.y, 0, "the page scrolled")
  }

  func testPageModeLeavesTheKeyboardOutOfTheEditorsInset() {
    let (page, editor) = page()
    editor.focus()
    caretLow(page, editor)
    editor.applyKeyboardTop((caretRow(editor).bottom - 100).rounded())
    draw(editor)
    XCTAssertEqual(editor.keyboardInset, 0)
    XCTAssertEqual(editor.contentOffset.y, 0, accuracy: 0.5)
  }

  func testKeyboardOffsetKeepsTheRowThatFarAboveTheKeyboard() {
    let (page, editor) = page()
    editor.focus()
    editor.setKeyboardOffset(52)
    caretLow(page, editor)
    let keyboard = (caretRow(editor).bottom - 100).rounded()
    editor.applyKeyboardTop(keyboard)
    XCTAssertLessThanOrEqual(caretRow(editor).bottom, keyboard - 52 + 0.5)
  }

  func testAnUnfocusedEditorLeavesThePageAlone() {
    let (page, editor) = page()
    caretLow(page, editor)
    let before = page.contentOffset.y
    editor.applyKeyboardTop((caretRow(editor).bottom - 100).rounded())
    XCTAssertEqual(page.contentOffset.y, before)
  }

  func testAHorizontalScrollerBetweenIsSkipped() {
    let (page, editor) = page(sideways: true)
    editor.focus()
    caretLow(page, editor)
    let keyboard = (caretRow(editor).bottom - 100).rounded()
    editor.applyKeyboardTop(keyboard)
    XCTAssertGreaterThan(page.contentOffset.y, 0, "the page scrolled")
    XCTAssertLessThanOrEqual(caretRow(editor).bottom, keyboard + 0.5)
  }

  func testKeyboardOffsetCoversAScrollingEditorThatEndsJustAboveTheKeyboard() {
    let editor = launch(width: 300, height: 400)
    editor.frame = CGRect(x: 0, y: 0, width: 300, height: 300)
    editor.setAvoidKeyboard(true)
    editor.setInitialText(text)
    editor.setKeyboardOffset(52)
    editor.focus()
    draw(editor)
    let before = editor.keyboardInset
    // The editor ends at 300 in a 400 pt window, 20 pt above the keyboard's top.
    editor.applyKeyboardTop(320)
    XCTAssertEqual(editor.keyboardInset - before, 32, accuracy: 0.5)
  }

  func testKeyboardOffsetIsLeftOutWhileTheKeyboardRests() {
    let editor = launch(width: 300, height: 400)
    editor.window?.rootViewController?.additionalSafeAreaInsets.bottom = 34
    editor.window?.layoutIfNeeded()
    editor.setAvoidKeyboard(true)
    // With the keyboard down the guide rests at the bottom, and the inset stays what it was before the offset.
    let resting = editor.keyboardInset
    editor.setKeyboardOffset(52)
    XCTAssertEqual(editor.keyboardInset, resting, accuracy: 0.5)
  }

  func testTheScrollerShrinkingWhileTheKeyboardIsUpRevealsAgain() {
    // The editor ends the page and the page sits at its end, so only room from a smaller scroller lifts the row.
    let (page, editor) = page(below: 0)
    editor.focus()
    page.contentOffset.y = page.contentSize.height - page.bounds.height
    // The last line, which the page at its end shows, so the caret move itself scrolls nothing.
    editor.core.setSelection(anchor: text.utf16.count, head: text.utf16.count)
    draw(editor)
    let keyboard = (caretRow(editor).bottom - 100).rounded()
    editor.applyKeyboardTop(keyboard)
    XCTAssertGreaterThan(caretRow(editor).bottom, keyboard, "the row starts covered")
    page.frame.size.height -= 200
    XCTAssertLessThanOrEqual(caretRow(editor).bottom, keyboard + 0.5)
  }

  func testClosingTheKeyboardLeavesAPageScrolledByHand() {
    let (page, editor) = page()
    editor.focus()
    caretLow(page, editor)
    editor.applyKeyboardTop((caretRow(editor).bottom - 100).rounded())
    // The caret scrolled out above the page by hand, then the keyboard closes with the focus kept.
    page.contentOffset.y += 700
    let scrolled = page.contentOffset.y
    editor.applyKeyboardTop((caretRow(editor).bottom + 2000).rounded())
    editor.applyKeyboardTop(.greatestFiniteMagnitude)
    XCTAssertEqual(page.contentOffset.y, scrolled)
  }

  func testTheScrollerMovingDownUnderTheKeyboardRevealsAgain() {
    let (page, editor) = page()
    editor.focus()
    caretLow(page, editor)
    let keyboard = (caretRow(editor).bottom + 50).rounded()
    editor.applyKeyboardTop(keyboard)
    // A header above grows: the scroller keeps its size and moves down, taking the row under the keyboard.
    page.frame.origin.y += 100
    XCTAssertLessThanOrEqual(caretRow(editor).bottom, keyboard + 0.5)
  }

  func testAPageScrolledByHandStaysWhereItIs() {
    let (page, editor) = page()
    editor.focus()
    caretLow(page, editor)
    editor.applyKeyboardTop((caretRow(editor).bottom - 100).rounded())
    page.contentOffset.y -= 50
    let scrolled = page.contentOffset.y
    page.layoutIfNeeded()
    draw(editor)
    XCTAssertEqual(page.contentOffset.y, scrolled)
  }

  func testAPageThatGainsRoomAfterFocusStillFollowsTheCaret() {
    let (page, editor) = page()
    // No vertical range at focus: the page fits, as a short exercise does before the keyboard opens.
    let full = page.contentSize
    page.contentSize = CGSize(width: 300, height: 600)
    editor.focus()
    draw(editor)
    page.contentSize = full
    caretLow(page, editor)
    let keyboard = (caretRow(editor).bottom - 100).rounded()
    editor.applyKeyboardTop(keyboard)
    // An arrow key moves the caret, as the keyboard's input does.
    let line = (text as NSString).range(of: "line 40\n").location
    editor.core.setSelection(anchor: line, head: line)
    editor.revealAfterInput()
    draw(editor)
    XCTAssertLessThanOrEqual(caretRow(editor).bottom, keyboard + 0.5)
  }

  func testAPageThatFitsAtFocusRevealsOnceItShrinks() {
    // No vertical range at focus, until the page gets shorter as a KeyboardAvoidingView makes it.
    let (page, editor) = page()
    page.contentSize = CGSize(width: 300, height: 600)
    editor.focus()
    caretLow(page, editor)
    let keyboard = (caretRow(editor).bottom - 100).rounded()
    editor.applyKeyboardTop(keyboard)
    XCTAssertGreaterThan(caretRow(editor).bottom, keyboard, "the row starts covered")
    page.frame.size.height -= 200
    XCTAssertLessThanOrEqual(caretRow(editor).bottom, keyboard + 0.5)
  }

  func testTheEditorGrowingAfterAShortRevealShowsTheCaret() {
    // The editor ends the page at its end, so the reveal comes up short until the app grows the editor.
    let (page, editor) = page(below: 0)
    editor.focus()
    page.contentOffset.y = page.contentSize.height - page.bounds.height
    editor.core.setSelection(anchor: text.utf16.count, head: text.utf16.count)
    draw(editor)
    let keyboard = (caretRow(editor).bottom - 100).rounded()
    editor.applyKeyboardTop(keyboard)
    XCTAssertGreaterThan(caretRow(editor).bottom, keyboard, "the row starts covered")
    editor.frame.size.height += 150
    page.contentSize.height += 150
    draw(editor)
    XCTAssertLessThanOrEqual(caretRow(editor).bottom, keyboard + 0.5)
  }

  func testEnterOnTheLastLineShowsTheNewRowOnceTheEditorGrows() {
    // Until the app grows the editor, its own reveal scrolls it a row, which the growth then gives back.
    let (page, editor) = page(below: 100)
    // Sizes the editor to its text, as an app does from onContentSizeChange.
    func fit() {
      let grow = editor.contentSize.height - editor.frame.height
      editor.frame.size.height += grow
      page.contentSize.height += grow
      draw(editor)
    }
    fit()
    editor.focus()
    page.contentOffset.y = page.contentSize.height - page.bounds.height
    editor.core.setSelection(anchor: text.utf16.count, head: text.utf16.count)
    draw(editor)
    let row = caretRow(editor)
    let keyboard = (row.bottom + (row.bottom - row.top) / 2).rounded()
    editor.applyKeyboardTop(keyboard)
    editor.typeText("\n")
    draw(editor)
    fit()
    XCTAssertLessThanOrEqual(caretRow(editor).bottom, keyboard + 0.5)
  }

  func testThePageGainingRoomAfterTheEditorGrowsShowsTheCaret() {
    // The editor takes its new height in one layout and the page's content size follows in a later one.
    let (page, editor) = page(below: 0)
    editor.focus()
    page.contentOffset.y = page.contentSize.height - page.bounds.height
    editor.core.setSelection(anchor: text.utf16.count, head: text.utf16.count)
    draw(editor)
    let keyboard = (caretRow(editor).bottom - 100).rounded()
    editor.applyKeyboardTop(keyboard)
    editor.frame.size.height += 150
    draw(editor)
    XCTAssertGreaterThan(caretRow(editor).bottom, keyboard, "still covered with no room")
    page.contentSize.height += 150
    XCTAssertLessThanOrEqual(caretRow(editor).bottom, keyboard + 0.5)
  }

  // A reveal that comes up short at the page's end, then the reader scrolls up 300 pt. Returns the page offset.
  private func shortRevealThenHandScroll(_ page: UIScrollView, _ editor: CodeEditorView) -> CGFloat {
    editor.focus()
    page.contentOffset.y = page.contentSize.height - page.bounds.height
    editor.core.setSelection(anchor: text.utf16.count, head: text.utf16.count)
    draw(editor)
    editor.applyKeyboardTop((caretRow(editor).bottom - 100).rounded())
    page.contentOffset.y -= 300
    return page.contentOffset.y
  }

  func testAPageScrolledByHandAfterAShortRevealStaysWhenItGrows() {
    let (page, editor) = page(below: 0)
    let scrolled = shortRevealThenHandScroll(page, editor)
    // A sibling grows the page.
    page.contentSize.height += 150
    draw(editor)
    XCTAssertEqual(page.contentOffset.y, scrolled)
  }

  func testAPageScrolledByHandAfterAShortRevealStaysWhenTheEditorGrows() {
    let (page, editor) = page(below: 0)
    let scrolled = shortRevealThenHandScroll(page, editor)
    // A gap opening under a line grows the editor.
    editor.frame.size.height += 1
    draw(editor)
    XCTAssertEqual(page.contentOffset.y, scrolled)
  }

  func testTheSameKeyboardTopAgainLeavesAPageScrolledByHand() {
    // The tracker applies the top on every frame of a keyboard animation and once at its end.
    let (page, editor) = page()
    editor.focus()
    caretLow(page, editor)
    let keyboard = (caretRow(editor).bottom - 100).rounded()
    editor.applyKeyboardTop(keyboard)
    page.contentOffset.y -= 80
    let scrolled = page.contentOffset.y
    editor.applyKeyboardTop(keyboard)
    XCTAssertEqual(page.contentOffset.y, scrolled)
  }

  func testAnOuterScrollerMovedByHandLeavesThePage() {
    let (page, editor) = page(nested: true)
    editor.focus()
    caretLow(page, editor)
    editor.applyKeyboardTop((caretRow(editor).bottom + 50).rounded())
    let scrolled = page.contentOffset.y
    // The outer scroller moved by hand takes the row under the keyboard, then a layout leaves the page its size.
    let outer = page.superview as! UIScrollView
    outer.contentOffset.y -= 200
    XCTAssertEqual(page.contentOffset.y, scrolled)
    page.contentSize.height += 1
    XCTAssertEqual(page.contentOffset.y, scrolled)
  }

  func testAnInsetGrowingDuringADragLeavesThePage() {
    let dragged = DraggedScrollView()
    let (page, editor) = page(scroller: dragged)
    editor.focus()
    editor.core.setSelection(anchor: 0, head: 0)
    draw(editor)
    // A large title grows back over the caret's row while the reader drags the page down.
    let scrolled = page.contentOffset.y - 10
    dragged.held = true
    page.contentInset.top = 100
    page.contentOffset.y -= 10
    XCTAssertEqual(page.contentOffset.y, scrolled)
    // The drag ends: a later layout compares with the room the drag left.
    dragged.held = false
    page.contentSize.height += 1
    XCTAssertEqual(page.contentOffset.y, scrolled)
  }

  func testAnInsetGrowingDuringAnAnimatedScrollLeavesThePage() {
    let (page, editor) = page()
    editor.focus()
    editor.core.setSelection(anchor: 0, head: 0)
    draw(editor)
    // A status bar tap scrolls the page to its top and the large title grows back over the caret's row on the way.
    let scrolled = page.contentOffset.y - 10
    page.contentInset.top = 100
    page.contentOffset.y -= 10
    XCTAssertEqual(page.contentOffset.y, scrolled)
    page.contentSize.height += 1
    XCTAssertEqual(page.contentOffset.y, scrolled)
  }

  func testTheKeyboardRisingWhileThePageCoastsShowsTheCaret() {
    let coasting = DraggedScrollView()
    let (page, editor) = page(scroller: coasting)
    editor.focus()
    caretLow(page, editor)
    coasting.coasting = true
    let keyboard = (caretRow(editor).bottom - 100).rounded()
    editor.applyKeyboardTop(keyboard)
    XCTAssertLessThanOrEqual(caretRow(editor).bottom, keyboard + 0.5)
  }

  func testAnInnerScrollerThatShrinksIntoThePageShowsTheCaret() {
    // The inner scroller fits its editor, so the outer one is the page until the inner one gets shorter.
    let (page, editor) = page(below: 0, nested: true)
    let outer = page.superview as! UIScrollView
    outer.contentSize.height = 2500
    page.frame.size.height = 1600
    editor.focus()
    editor.core.setSelection(anchor: 0, head: 0)
    draw(editor)
    let row = caretRow(editor)
    let line = Int((400 - row.top) / (row.bottom - row.top))
    let offset = (text as NSString).range(of: "line \(line)\n").location
    editor.core.setSelection(anchor: offset, head: offset)
    draw(editor)
    editor.applyKeyboardTop((caretRow(editor).bottom + 100).rounded())
    page.frame.size.height = 300
    let bottom = page.convert(page.bounds, to: nil).maxY
    XCTAssertLessThanOrEqual(caretRow(editor).bottom, bottom + 0.5)
  }

  func testAShortRevealIsDroppedWhenAScrollerAboveMoves() {
    let (page, editor) = page(below: 0, nested: true)
    let outer = page.superview as! UIScrollView
    editor.focus()
    page.contentOffset.y = page.contentSize.height - page.bounds.height
    editor.core.setSelection(anchor: text.utf16.count, head: text.utf16.count)
    draw(editor)
    // The page sits at its end, so the reveal comes up short, then the outer scroller moves by hand.
    editor.applyKeyboardTop((caretRow(editor).bottom - 100).rounded())
    outer.contentOffset.y -= 200
    let scrolled = page.contentOffset.y
    // Content grows below the editor, which retries a short reveal while the page sits where the reveal left it.
    page.contentSize.height += 400
    XCTAssertEqual(page.contentOffset.y, scrolled)
  }

  func testAKeyboardRisingInSmallStepsShowsTheCaret() {
    let (page, editor) = page()
    editor.focus()
    caretLow(page, editor)
    // The keyboard's top starts at the row's bottom and rises a fraction of a point at a time.
    var keyboard = caretRow(editor).bottom
    editor.applyKeyboardTop(keyboard)
    for _ in 0..<10 {
      keyboard -= 0.3
      editor.applyKeyboardTop(keyboard)
    }
    XCTAssertLessThanOrEqual(caretRow(editor).bottom, keyboard + 0.5)
  }

  func testAShortRevealThatScrollsPartWayTriesAgainWhenThePageGrows() {
    // The editor ends the page at its end, so the first reveal comes up short.
    let (page, editor) = page(below: 0)
    editor.focus()
    page.contentOffset.y = page.contentSize.height - page.bounds.height
    editor.core.setSelection(anchor: text.utf16.count, head: text.utf16.count)
    draw(editor)
    let keyboard = (caretRow(editor).bottom - 100).rounded()
    editor.applyKeyboardTop(keyboard)
    // Content below grows by less than the reveal needs, so the second reveal scrolls part of the way.
    page.contentSize.height += 50
    XCTAssertGreaterThan(caretRow(editor).bottom, keyboard, "the row is still covered")
    page.contentSize.height += 150
    XCTAssertLessThanOrEqual(caretRow(editor).bottom, keyboard + 0.5)
  }

  func testAnInsetGrowingDuringAScrollAfterASmallKeyboardStepLeavesThePage() {
    let (page, editor) = page()
    editor.focus()
    editor.core.setSelection(anchor: 0, head: 0)
    draw(editor)
    // The keyboard settles a quarter point higher, a loss too small to count that the next checks carry.
    editor.applyKeyboardTop(400)
    editor.applyKeyboardTop(399.75)
    // A status bar tap scrolls the page to its top and the large title grows back over the caret's row on the way.
    let scrolled = page.contentOffset.y - 10
    page.contentInset.top = 100
    page.contentOffset.y -= 10
    XCTAssertEqual(page.contentOffset.y, scrolled)
    page.contentSize.height += 1
    XCTAssertEqual(page.contentOffset.y, scrolled)
  }

  func testAShortRevealWaitsWhileAFingerHoldsThePage() {
    let dragged = DraggedScrollView()
    // The editor ends the page at its end, so the reveal comes up short.
    let (page, editor) = page(below: 0, scroller: dragged)
    editor.focus()
    page.contentOffset.y = page.contentSize.height - page.bounds.height
    editor.core.setSelection(anchor: text.utf16.count, head: text.utf16.count)
    draw(editor)
    let keyboard = (caretRow(editor).bottom - 100).rounded()
    editor.applyKeyboardTop(keyboard)
    XCTAssertGreaterThan(caretRow(editor).bottom, keyboard, "the row starts covered")
    // The editor grows under a resting finger, which gives the reveal the room it lacked.
    let held = page.contentOffset.y
    dragged.held = true
    editor.frame.size.height += 150
    page.contentSize.height += 150
    draw(editor)
    XCTAssertEqual(page.contentOffset.y, held)
    // The finger lifts with the page where it was, so the next change tries again.
    dragged.held = false
    page.contentSize.height += 1
    XCTAssertLessThanOrEqual(caretRow(editor).bottom, keyboard + 0.5)
  }

  func testACaretMovedUnderARestingFingerStillShowsTheCaret() {
    let dragged = DraggedScrollView()
    let (page, editor) = page(scroller: dragged)
    editor.focus()
    editor.core.setSelection(anchor: 0, head: 0)
    draw(editor)
    editor.applyKeyboardTop(400)
    // A hardware keyboard moves the caret under the software keyboard's top while a finger rests on the page.
    dragged.held = true
    let offset = (text as NSString).range(of: "line 30\n").location
    editor.core.setSelection(anchor: offset, head: offset)
    editor.revealAfterInput()
    draw(editor)
    XCTAssertLessThanOrEqual(caretRow(editor).bottom, 400.5)
  }
}

/// A scroller whose drag and deceleration a test turns on and off.
private final class DraggedScrollView: UIScrollView {
  var held = false
  var coasting = false
  override var isDragging: Bool { held }
  override var isDecelerating: Bool { coasting }
}

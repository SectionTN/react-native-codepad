import UIKit
import XCTest

@testable import Codepad

/// The suggestion list the editor draws, in real windows with real frames.
@MainActor
final class SuggestionsTests: XCTestCase {
  /// A finger or a mouse button that a test puts where it wants. UIKit makes no touches for others.
  private final class Finger: UITouch {
    var point = CGPoint.zero
    var kind = UITouch.TouchType.direct

    override var type: UITouch.TouchType { kind }

    override func location(in view: UIView?) -> CGPoint { view?.convert(point, from: nil) ?? point }
  }

  private final class Press: UIEvent {
    var buttons: UIEvent.ButtonMask = []
    override var buttonMask: UIEvent.ButtonMask { buttons }
  }

  private final class Mouse: UIHoverGestureRecognizer {
    var point = CGPoint.zero
    override var state: UIGestureRecognizer.State {
      get { .changed }
      set {}
    }
    override func location(in view: UIView?) -> CGPoint { view?.convert(point, from: nil) ?? point }
  }

  private let words = "console\ncontext\ncontinue\n"

  private var theme: ThemeColors {
    func color(_ css: String) -> CGColor { ThemeColors.parse(css: css)! }
    let base = ThemeColors.default
    let popup = PopupColors(
      background: color("#f6f6f6"), foreground: color("#1f2328"), selectedForeground: color("#1f2328"),
      detail: color("#6a727a"), selectedDetail: color("#595f67"), border: color("#d8d8d9"),
      selected: color("#c7daf0"), match: color("#8250df"), selectedMatch: color("#8250df"),
      badges: [KindBadge(letter: "", color: "#6a727a", selectedColor: "#6a727a", fill: "#00000000")])
    return ThemeColors(
      background: base.background, foreground: base.foreground, gutterBackground: base.gutterBackground,
      gutterForeground: base.gutterForeground, gutterActiveForeground: base.gutterActiveForeground,
      activeLine: base.activeLine, selection: base.selection, cursor: base.cursor,
      matchingBracket: base.matchingBracket, searchMatch: base.searchMatch, searchMatchActive: base.searchMatchActive,
      tokens: [:], popup: popup)
  }

  private func prepare(
    _ editor: CodeEditorView, _ display: CompletionDisplay, text: String? = nil, provider: Bool = false
  ) {
    let text = text ?? words
    editor.setTheme(theme)
    editor.setInitialText(text)
    let labels = CompletionLabels(
      loading: "Loading", empty: "Nothing", counts: (1...100).map { "\($0) words" },
      kinds: Array(repeating: "", count: 11))
    editor.setCompletions(
      CompletionConfig(enabled: true, builtIn: !provider, provider: provider, display: display, labels: labels))
    editor.focus()
    editor.core.setSelection(anchor: text.utf16.count, head: text.utf16.count)
    editor.layoutIfNeeded()
  }

  private func open(_ display: CompletionDisplay = .popup) -> CodeEditorView {
    let editor = launch(width: 390, height: 600)
    prepare(editor, display)
    return editor
  }

  /// Letters of a hardware keyboard, so the first row is highlighted, or of the one on the screen.
  private func type(_ letters: String, _ editor: CodeEditorView, onScreen: Bool = false) {
    let keys: [Character: UIKeyboardHIDUsage] = ["c": .keyboardC, "o": .keyboardO, "n": .keyboardN]
    for letter in letters {
      if !onScreen, let key = keys[letter] { _ = editor.textInput.pressed(key, modifiers: []) }
      editor.textInput.insertText(String(letter))
      if !onScreen, let key = keys[letter] { _ = editor.textInput.released(key) }
      editor.layoutIfNeeded()
    }
  }

  private func panel(_ editor: CodeEditorView) -> SuggestionPanel? {
    editor.suggestionOverlay?.panel.flatMap { $0.isHidden ? nil : $0 }
  }

  private func rows(_ panel: SuggestionPanel) -> [SuggestionRow] {
    panel.list.visibleCells.compactMap { $0 as? SuggestionRow }.sorted {
      ($0.frame.minY, $0.frame.minX) < ($1.frame.minY, $1.frame.minX)
    }
  }

  private func middle(_ view: UIView) -> CGPoint {
    view.convert(CGPoint(x: view.bounds.midX, y: view.bounds.midY), to: nil)
  }

  private func watch(_ view: UIView) throws -> TouchWatch {
    try XCTUnwrap(view.gestureRecognizers?.compactMap { $0 as? TouchWatch }.first)
  }

  /// What UIKit would give a touch at a point of the window to.
  private func isOn(_ panel: SuggestionPanel, _ point: CGPoint, _ window: UIWindow) -> Bool {
    window.hitTest(point, with: nil)?.isDescendant(of: panel) ?? false
  }

  private func tap(
    _ panel: SuggestionPanel, at point: CGPoint, by move: CGFloat = 0, buttons: UIEvent.ButtonMask = []
  ) throws {
    XCTAssertTrue(isOn(panel, point, try XCTUnwrap(panel.window)), "the touch goes to the list")
    let finger = Finger()
    let event = Press()
    finger.point = point
    event.buttons = buttons
    let watch = try watch(panel)
    watch.touchesBegan([finger], with: event)
    finger.point.y += move
    watch.touchesMoved([finger], with: event)
    watch.touchesEnded([finger], with: event)
    watch.reset()
  }

  // The rows have to be there before the transaction commits, so nothing here waits for another turn.
  func testTheLetterAndItsListAreInOneFrame() throws {
    let editor = open()
    type("c", editor)
    XCTAssertNil(panel(editor))
    editor.textInput.insertText("o")
    editor.layoutIfNeeded()
    let list = try XCTUnwrap(panel(editor))
    XCTAssertEqual(rows(list).map(\.accessibilityLabel), ["continue", "context", "console"])
    XCTAssertNil(list.layer.animationKeys(), "the place comes without a motion")
    type("ns", editor)
    XCTAssertEqual(rows(list).map(\.accessibilityLabel), ["console"])
    XCTAssertEqual(list.bounds.height, 30 + 2, accuracy: 0.01)
  }

  func testAnEditorOfThreeLinesGetsAListOutsideOfItsBox() throws {
    let editor = open()
    editor.frame = CGRect(x: 0, y: 0, width: 300, height: 70)
    editor.layoutIfNeeded()
    type("co", editor)
    let list = try XCTUnwrap(panel(editor))
    XCTAssertIdentical(list.superview, editor.window)
    XCTAssertGreaterThan(list.frame.maxY, editor.convert(editor.bounds, to: nil).maxY)
    XCTAssertTrue(editor.textInput.isFirstResponder)
  }

  func testATapTakesTheRowAndASecondTapReachesNoText() throws {
    let editor = open()
    type("co", editor, onScreen: true)
    let list = try XCTUnwrap(panel(editor))
    let window = try XCTUnwrap(editor.window)
    let point = middle(rows(list)[1])
    try tap(list, at: point)
    XCTAssertEqual(editor.core.document.text(), words + "context")
    XCTAssertTrue(editor.textInput.isFirstResponder)
    editor.layoutIfNeeded()
    // It fades now, and still takes what comes. In front of it lies the cover, which outlives it.
    XCTAssertTrue(isOn(list, middle(rows(list)[0]), window))
    func isForTheText(_ point: CGPoint) -> Bool {
      window.hitTest(point, with: nil)?.isDescendant(of: editor) ?? false
    }
    XCTAssertFalse(isForTheText(point), "the second half of a double tap")
    spin(until: { self.panel(editor) == nil })
    XCTAssertFalse(isForTheText(point), "without the popup too")
    XCTAssertTrue(isForTheText(CGPoint(x: point.x + 30, y: point.y)), "another place has its touches back")
    spin(until: { isForTheText(point) })
    XCTAssertTrue(isForTheText(point), "a later tap is for the text")
  }

  // Further from the first than what stays over its place, and still a double tap for the editor.
  func testASecondTapFurtherAwayMovesNoCaretAndALaterOneDoes() throws {
    for (display, away) in [(CompletionDisplay.popup, CGPoint(x: 30, y: 0)), (.strip, CGPoint(x: 0, y: -35))] {
      let editor = launch(width: 390, height: 600)
      prepare(editor, display, text: words + String(repeating: "\nline", count: 60))
      editor.core.setSelection(anchor: words.utf16.count, head: words.utf16.count)
      type("co", editor, onScreen: true)
      let list = try XCTUnwrap(panel(editor))
      let point = middle(rows(list)[0])
      try tap(list, at: point)
      spin(until: { display == .strip || self.panel(editor) == nil })
      let caret = editor.core.selection
      let place = editor.textInput.convert(CGPoint(x: point.x + away.x, y: point.y + away.y), from: nil)
      func tapText() {
        let now = ProcessInfo.processInfo.systemUptime
        editor.textInput.gestures.machine.down(x: place.x, y: place.y, time: now)
        editor.textInput.gestures.machine.up(x: place.x, y: place.y, time: now)
      }
      tapText()
      XCTAssertEqual(editor.core.selection, caret, "\(display)")
      RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.35))
      tapText()
      XCTAssertNotEqual(editor.core.selection, caret, "\(display)")
    }
  }

  func testAnotherFontGivesTheOpenListAndItsRoomTheirSizesAnew() throws {
    for display in [CompletionDisplay.popup, .strip] {
      let editor = launch(width: 390, height: 600)
      editor.window?.traitOverrides.preferredContentSizeCategory = .accessibilityLarge
      editor.setAvoidKeyboard(true)
      editor.setFont(family: nil, size: 30, lineHeight: 1.4)
      prepare(editor, display)
      type("co", editor, onScreen: true)
      let list = try XCTUnwrap(panel(editor))
      for size in [CGFloat(14), 30] {
        let before = list.ink?.style.labelSize
        editor.setFont(family: nil, size: size, lineHeight: 1.4)
        editor.layoutIfNeeded()
        XCTAssertNotEqual(list.ink?.style.labelSize, before, "\(display) \(size)")
        if display == .strip {
          XCTAssertEqual(try XCTUnwrap(editor.suggestionOverlay).room(), list.bounds.height, accuracy: 0.01, "\(size)")
        }
      }
    }
  }

  func testASecondTapTakesNothingOfAListThatOpensMeanwhile() throws {
    for display in [CompletionDisplay.popup, .strip] {
      let editor = open(display)
      type("co", editor, onScreen: true)
      let list = try XCTUnwrap(panel(editor))
      let window = try XCTUnwrap(editor.window)
      let point = middle(rows(list)[1])
      try tap(list, at: point)
      type(" co", editor, onScreen: true)
      XCTAssertIdentical(try XCTUnwrap(panel(editor)), list)
      XCTAssertFalse(isOn(list, point, window), "\(display)")
      spin(until: { self.isOn(list, point, window) })
      XCTAssertTrue(isOn(list, point, window), "a later tap takes a row, \(display)")
    }
  }

  // A command field can go as soon as its word is in, and what the app has under the popup must not get the second tap.
  func testASecondTapReachesNothingWhenTheEditorIsGone() throws {
    for end in [{ (e: CodeEditorView) in e.setReadOnly(true) }, { $0.removeFromSuperview() }] {
      let editor = open()
      type("co", editor, onScreen: true)
      let list = try XCTUnwrap(panel(editor))
      let window = try XCTUnwrap(editor.window)
      let button = UIButton(frame: CGRect(x: 0, y: 0, width: 390, height: 600))
      editor.superview?.insertSubview(button, belowSubview: editor)
      let point = middle(rows(list)[1])
      try tap(list, at: point)
      end(editor)
      editor.isHidden = true
      XCTAssertNil(list.window)
      XCTAssertNotIdentical(window.hitTest(point, with: nil), button)
      spin(until: { window.hitTest(point, with: nil) === button })
      XCTAssertIdentical(window.hitTest(point, with: nil), button, "a later tap is for the app")
      button.removeFromSuperview()
    }
  }

  // The items it did not read by then are gone with its list.
  func testAStripThatStaysAfterItsWordDoesNotScrollAndTheNextOneDoes() throws {
    let editor = open(.strip)
    type("co", editor, onScreen: true)
    let list = try XCTUnwrap(panel(editor))
    XCTAssertTrue(list.list.isScrollEnabled)
    type(" ", editor, onScreen: true)
    XCTAssertNotNil(panel(editor), "it stays")
    XCTAssertFalse(list.list.isScrollEnabled)
    type("co", editor, onScreen: true)
    XCTAssertTrue(list.list.isScrollEnabled)
  }

  func testAFingerThatScrollsAndTheRightButtonTakeNothing() throws {
    let editor = open()
    type("co", editor)
    let list = try XCTUnwrap(panel(editor))
    let point = middle(rows(list)[1])
    try tap(list, at: point, by: 14)
    try tap(list, at: point, buttons: .secondary)
    XCTAssertEqual(editor.core.document.text(), words + "co")
    XCTAssertNotNil(panel(editor))
  }

  func testAMouseThatRestsHighlightsNothingAndOneThatMovesTheRowUnderIt() throws {
    let editor = open()
    type("co", editor)
    let list = try XCTUnwrap(panel(editor))
    let mouse = Mouse()
    let hovers = NSSelectorFromString("hovers:")
    mouse.point = middle(rows(list)[2])
    for _ in 0..<2 { _ = list.perform(hovers, with: mouse) }
    editor.layoutIfNeeded()
    XCTAssertEqual(editor.completions.current.selected, 0, "the list came under it")
    mouse.point.x += 3
    _ = list.perform(hovers, with: mouse)
    editor.layoutIfNeeded()
    XCTAssertEqual(editor.completions.current.selected, 2)
    XCTAssertTrue(rows(list)[2].accessibilityTraits.contains(.selected))
  }

  func testTheStripStandsOnTheKeyboardAndTheAppsBarAndLeavesWithThem() throws {
    let editor = open(.auto)
    editor.setKeyboardOffset(20)
    editor.applyKeyboardTop(300)
    type("co", editor, onScreen: true)
    let list = try XCTUnwrap(panel(editor))
    XCTAssertEqual(list.frame, CGRect(x: 0, y: 300 - 20 - 42, width: 390, height: 42))
    XCTAssertEqual(editor.keyboardInset, 0, "without avoidKeyboard the text stays where it is")
    let chips = rows(list)
    XCTAssertEqual(chips.map(\.accessibilityLabel), ["continue", "context", "console"])
    XCTAssertEqual(chips.map(\.frame.minY), [5, 5, 5])
    XCTAssertEqual(chips.map(\.frame.height), [32, 32, 32])
    XCTAssertEqual(chips[0].frame.minX, 10)
    XCTAssertEqual(chips[1].frame.minX - chips[0].frame.maxX, 6)
    XCTAssertEqual(chips[2].frame.minX - chips[1].frame.maxX, 6)
    // A finger pulls the keyboard down, and no frame passes.
    editor.applyKeyboardTop(400, rest: 300)
    XCTAssertEqual(list.frame.maxY, 380)
    editor.layoutIfNeeded()
    XCTAssertTrue(editor.completions.open)
    // It lets go, and the strip goes down with the keyboard.
    editor.applyKeyboardTop(400, rest: 600)
    XCTAssertFalse(editor.completions.open)
    editor.layoutIfNeeded()
    editor.applyKeyboardTop(500, rest: 600)
    XCTAssertEqual(list.frame.maxY, 480)
    XCTAssertGreaterThan(list.body.transform.ty, 0)
    editor.applyKeyboardTop(600)
    XCTAssertNil(panel(editor))
  }

  // The keyboard came up before the list was asked for, and its real notifications reach the tracker.
  func testTheListStandsOnTheKeyboardTheSystemTellsOf() throws {
    let editor = open(.auto)
    let window = try XCTUnwrap(editor.window)
    let space = try XCTUnwrap(window.windowScene).screen.coordinateSpace
    let end = window.convert(CGRect(x: 0, y: 300, width: 390, height: 300), to: space)
    NotificationCenter.default.post(
      name: UIResponder.keyboardWillChangeFrameNotification, object: nil,
      userInfo: [
        UIResponder.keyboardAnimationDurationUserInfoKey: 2.0, UIResponder.keyboardAnimationCurveUserInfoKey: 7,
        UIResponder.keyboardFrameEndUserInfoKey: NSValue(cgRect: end),
      ])
    type("co", editor, onScreen: true)
    let list = try XCTUnwrap(panel(editor))
    XCTAssertEqual(list.bounds.width, 390, "a strip, though the keyboard is still on its way")
    let before = list.frame.maxY
    spin(until: { list.frame.maxY < before - 20 })
    XCTAssertLessThan(list.frame.maxY, before - 20, "it rides the keyboard")
  }

  func testAPopupThatGetsLowerKeepsItsHighlightInView() throws {
    let editor = launch(width: 390, height: 600)
    prepare(editor, .popup, text: (0..<20).map { "co\($0)" }.joined(separator: " ") + "\n")
    type("co", editor)
    for _ in 0..<6 { XCTAssertTrue(editor.listTakes(.down)) }
    editor.layoutIfNeeded()
    let list = try XCTUnwrap(panel(editor))
    let high = list.bounds.height
    let label = try XCTUnwrap(editor.completions.row(at: 6)).label
    editor.applyKeyboardTop(200)
    spin(until: { list.bounds.height < high })
    XCTAssertLessThan(list.bounds.height, high - 56, "the keyboard takes at least two rows")
    let lit = try XCTUnwrap(rows(list).first { $0.accessibilityLabel == label }, "its row is there")
    XCTAssertTrue(list.list.bounds.contains(lit.frame), "\(lit.frame) in \(list.list.bounds)")
  }

  func testTheChipsFitTheWindowAfterATurn() throws {
    let editor = launch(width: 390, height: 600)
    prepare(editor, .strip, text: String(repeating: "co", count: 40) + "\n")
    type("co", editor, onScreen: true)
    let list = try XCTUnwrap(panel(editor))
    XCTAssertEqual(rows(list).map(\.frame.width), [370])
    layout(editor, width: 600, height: 390)
    XCTAssertEqual(list.frame, CGRect(x: 0, y: 390 - 42, width: 600, height: 42))
    XCTAssertEqual(rows(list).map(\.frame.width), [420])
  }

  // The chips are measured a hundred at a time. The items come from an app, since a file gives 100 names at most.
  func testAStripOfManyItemsScrollsToItsLastOne() throws {
    let editor = launch(width: 390, height: 600)
    var asked: Int?
    editor.onCompletionRequest = { request, _ in asked = request?.id ?? asked }
    prepare(editor, .strip, provider: true)
    type("co", editor, onScreen: true)
    spin(until: { asked != nil })
    let labels = (0..<250).map { "co\($0)" }
    editor.completions.answer(
      try XCTUnwrap(asked), items: labels.flatMap { [Int32($0.utf16.count), -1, -1, -1, -1, 0, 0, -1, -1, 0] },
      text: labels.joined(), incomplete: false)
    editor.layoutIfNeeded()
    let list = try XCTUnwrap(panel(editor))
    XCTAssertEqual(list.list.numberOfItems(inSection: 0), 100)
    for _ in 0..<10 {
      list.list.contentOffset.x = list.list.contentSize.width - 390
      list.list.layoutIfNeeded()
    }
    XCTAssertEqual(list.list.numberOfItems(inSection: 0), 250)
    XCTAssertEqual(rows(list).last?.accessibilityLabel, editor.completions.row(at: 249)?.label)
    type("1", editor, onScreen: true)
    XCTAssertEqual(list.list.contentOffset.x, 0, "other items start at the front")
  }

  func testAKeyboardThatFloatsAndTheBarOfAHardwareOneGiveAPopup() throws {
    for top: CGFloat in [600, 520] {
      let editor = open(.auto)
      editor.applyKeyboardTop(top)
      type("co", editor)
      let list = try XCTUnwrap(panel(editor))
      XCTAssertLessThan(list.bounds.width, 390, "\(top)")
    }
  }

  func testTheCaretStaysOverTheStripInAnEditorThatScrolls() {
    let editor = launch(width: 390, height: 600)
    prepare(editor, .auto, text: String(repeating: "word\n", count: 80))
    editor.setAvoidKeyboard(true)
    editor.applyKeyboardTop(300)
    editor.layoutIfNeeded()
    XCTAssertEqual(editor.keyboardInset, 300 + 42)
    XCTAssertLessThanOrEqual(editor.latestFrame.caret?.maxY ?? .infinity, 300 - 42)
    editor.blur()
    XCTAssertEqual(editor.keyboardInset, 300)
  }

  func testTheCaretStaysOverTheStripOnAPageThatScrolls() throws {
    let editor = launch(width: 390, height: 600)
    let page = try page(editor)
    editor.setCompletions(CompletionConfig(enabled: true, display: .auto))
    editor.frame.size.height = 800
    editor.setInitialText(String(repeating: "word\n", count: 20))
    editor.setScrollEnabled(false)
    editor.setAvoidKeyboard(true)
    editor.core.setSelection(anchor: 60, head: 60)
    page.layoutIfNeeded()
    editor.applyKeyboardTop(300)
    page.layoutIfNeeded()
    let caret = try XCTUnwrap(editor.latestFrame.caret)
    XCTAssertEqual(editor.convert(caret, to: nil).maxY, 300 - 42, accuracy: 1.5)
  }

  func testTheTextStandsStillWhileAFingerIsDown() throws {
    let editor = launch(width: 390, height: 600)
    prepare(editor, .auto, text: String(repeating: "word\n", count: 80))
    editor.setAvoidKeyboard(true)
    editor.blur()
    editor.applyKeyboardTop(300)
    let finger = Finger()
    let watch = try watch(editor)
    watch.touchesBegan([finger], with: Press())
    editor.focus()
    XCTAssertEqual(editor.keyboardInset, 300)
    watch.touchesEnded([finger], with: Press())
    XCTAssertEqual(editor.keyboardInset, 342)
  }

  func testAListInAModalIsOverIt() throws {
    let below = launch(width: 390, height: 600)
    let window = try XCTUnwrap(below.window)
    let modal = UIViewController()
    modal.modalPresentationStyle = .overFullScreen
    let editor = CodeEditorView(frame: CGRect(x: 0, y: 0, width: 390, height: 300))
    modal.view.addSubview(editor)
    window.rootViewController?.present(modal, animated: false)
    spin(until: { editor.window != nil })
    prepare(editor, .popup)
    type("co", editor)
    let list = try XCTUnwrap(panel(editor))
    // Beside the view that holds the presented screen VoiceOver would not find it.
    XCTAssertIdentical(list.superview, modal.presentationController?.containerView)
    XCTAssertIdentical(list.superview?.subviews.last, list)
    XCTAssertTrue(isOn(list, middle(rows(list)[0]), window))
    window.rootViewController?.dismiss(animated: false)
  }

  func testAListFollowsAnEditorThatMovesOutOfAModalThatCloses() throws {
    for display in [CompletionDisplay.popup, .strip] { try followsOutOfAModal(display) }
  }

  private func followsOutOfAModal(_ display: CompletionDisplay) throws {
    let below = launch(width: 390, height: 600)
    let window = try XCTUnwrap(below.window)
    let root = try XCTUnwrap(window.rootViewController)
    let modal = UIViewController()
    modal.modalPresentationStyle = .overFullScreen
    let editor = CodeEditorView(frame: CGRect(x: 0, y: 0, width: 390, height: 300))
    modal.view.addSubview(editor)
    root.present(modal, animated: false)
    spin(until: { editor.window != nil })
    prepare(editor, display)
    type("co", editor)
    let list = try XCTUnwrap(panel(editor))
    root.view.addSubview(editor)
    root.dismiss(animated: false)
    spin(until: { root.presentedViewController == nil && list.window == nil }, timeout: 0.5)
    spin(until: { !editor.completions.open || list.window === window })
    XCTAssertTrue(!editor.completions.open || list.window === window, "no key takes a row that nobody sees, \(display)")
  }

  // The app can put a view of its own over the window between two lists.
  func testAListThatOpensAgainIsInFront() throws {
    let editor = open()
    let window = try XCTUnwrap(editor.window)
    type("co", editor)
    let list = try XCTUnwrap(panel(editor))
    XCTAssertTrue(editor.listTakes(.escape))
    spin(until: { self.panel(editor) == nil })
    window.addSubview(UIView())
    editor.showCompletions()
    editor.layoutIfNeeded()
    XCTAssertIdentical(try XCTUnwrap(panel(editor)), list)
    XCTAssertIdentical(window.subviews.last, list)
  }

  func testAScrollNeverEndsTheWatchOfATouchAndATapThatStopsItTakesNothing() throws {
    final class Moving: UIScrollView {
      override var isDecelerating: Bool { true }
    }
    let editor = launch(width: 390, height: 600)
    prepare(editor, .popup, text: (0..<20).map { "co\($0)" }.joined(separator: " ") + "\n")
    type("co", editor, onScreen: true)
    let list = try XCTUnwrap(panel(editor))
    XCTAssertFalse(try watch(list).canBePrevented(by: list.list.panGestureRecognizer), "it hears of the lift")
    let text = editor.core.document.text()
    list.scrollViewDidScroll(Moving())
    try tap(list, at: middle(list))
    XCTAssertEqual(editor.core.document.text(), text, "a finger that stops the list")
    spin(until: { false }, timeout: 0.1)
    try tap(list, at: middle(list))
    XCTAssertNotEqual(editor.core.document.text(), text, "the next tap takes a row")
  }

  func testAWheelThatTurnsUpOrDownMovesTheChips() throws {
    final class Wheel: UIPanGestureRecognizer {
      var turn = CGPoint.zero
      override func translation(in view: UIView?) -> CGPoint { turn }
      override func setTranslation(_ translation: CGPoint, in view: UIView?) { turn = translation }
    }
    let editor = launch(width: 390, height: 600)
    prepare(editor, .strip, text: (0..<20).map { "co\($0)" }.joined(separator: " ") + "\n")
    type("co", editor, onScreen: true)
    let strip = try XCTUnwrap(panel(editor) as? SuggestionStrip)
    func turn(_ x: CGFloat, _ y: CGFloat) -> CGFloat {
      let wheel = Wheel()
      wheel.turn = CGPoint(x: x, y: y)
      strip.wheels(wheel)
      return strip.list.contentOffset.x
    }
    XCTAssertEqual(turn(0, -60), 60)
    XCTAssertEqual(turn(-60, 0), 120, "sideways too")
    XCTAssertEqual(strip.list.panGestureRecognizer.allowedScrollTypesMask, .continuous, "one of them hears the wheel")
    XCTAssertEqual(turn(0, 9000), 0, "not past its start")
    XCTAssertEqual(turn(0, -9000), strip.list.contentSize.width - strip.list.bounds.width, accuracy: 0.5)
    let wheel = strip.gestureRecognizers?.compactMap { $0 as? UIPanGestureRecognizer }.first
    XCTAssertEqual(wheel?.allowedScrollTypesMask, .discrete)
    XCTAssertEqual(wheel?.allowedTouchTypes, [], "a finger scrolls the list itself")
  }

  func testAnEditorThatLeavesTakesItsListAlongAndNothingKeepsIt() throws {
    weak var gone: SuggestionOverlay?
    weak var list: SuggestionPanel?
    let window = try autoreleasepool {
      let editor = open()
      let window = try XCTUnwrap(editor.window)
      type("co", editor)
      gone = editor.suggestionOverlay
      list = panel(editor)
      XCTAssertNotNil(list)
      window.rootViewController = UIViewController()
      XCTAssertNil(list?.superview)
      return window
    }
    spin(until: { gone == nil && list == nil })
    XCTAssertNil(gone, "a link, an observer or a timer keeps the list")
    XCTAssertNil(list)
    XCTAssertTrue(window.subviews.allSatisfy { !($0 is SuggestionPanel) })
  }

  private func page(_ editor: CodeEditorView) throws -> UIScrollView {
    let window = try XCTUnwrap(editor.window)
    let page = UIScrollView(frame: window.bounds)
    page.contentInsetAdjustmentBehavior = .never
    page.contentSize = CGSize(width: 390, height: 3000)
    let controller = UIViewController()
    controller.view = page
    window.rootViewController = controller
    editor.frame = CGRect(x: 0, y: 200, width: 390, height: 200)
    page.addSubview(editor)
    window.layoutIfNeeded()
    prepare(editor, .popup)
    return page
  }

  func testAPageMovesTheListWithItsWord() throws {
    let editor = launch(width: 390, height: 600)
    let page = try page(editor)
    type("co", editor)
    let list = try XCTUnwrap(panel(editor))
    let before = list.frame.minY
    page.contentOffset.y = 30
    XCTAssertEqual(list.frame.minY, before - 30, accuracy: 0.5, "in the frame of the scroll")
    page.contentOffset.y = 2000
    editor.layoutIfNeeded()
    XCTAssertFalse(editor.completions.open)
  }

  // No view hears when only a parent moves, as a sheet does.
  func testAParentThatMovesTakesTheListAlong() throws {
    let editor = open()
    let window = try XCTUnwrap(editor.window)
    let sheet = UIView(frame: CGRect(x: 0, y: 0, width: 390, height: 600))
    let controller = UIViewController()
    controller.view.addSubview(sheet)
    window.rootViewController = controller
    sheet.addSubview(editor)
    prepare(editor, .popup)
    type("co", editor)
    let list = try XCTUnwrap(panel(editor))
    let before = list.frame.minY
    sheet.frame.origin.y = 40
    spin(until: { list.frame.minY > before })
    XCTAssertEqual(list.frame.minY, before + 40, accuracy: 0.5)
    // On its way back it is where the screen shows it, and not where it will be.
    UIView.animate(withDuration: 1, delay: 0, options: .curveLinear) { sheet.frame.origin.y = 0 }
    spin(until: { list.frame.minY < before + 39 })
    XCTAssertGreaterThan(list.frame.minY, before + 1)
    XCTAssertLessThan(list.frame.minY, before + 39)
  }

  func testAnotherEditorThatTakesTheFocusClosesTheList() throws {
    let first = open()
    type("co", first)
    let second = CodeEditorView(frame: CGRect(x: 0, y: 300, width: 390, height: 200))
    first.superview?.addSubview(second)
    prepare(second, .popup)
    type("co", second)
    first.layoutIfNeeded()
    spin(until: { self.panel(first) == nil })
    XCTAssertNil(panel(first))
    XCTAssertNotNil(panel(second))
  }

  func testTheListClosesWhenTheAppGoesAway() throws {
    let editor = open()
    type("co", editor)
    let scene = try XCTUnwrap(editor.window?.windowScene)
    NotificationCenter.default.post(name: UIScene.willDeactivateNotification, object: scene)
    NotificationCenter.default.post(name: UIScene.didActivateNotification, object: scene)
    spin(until: { false }, timeout: 0.7)
    XCTAssertTrue(editor.completions.open, "a banner")
    NotificationCenter.default.post(name: UIScene.didEnterBackgroundNotification, object: scene)
    XCTAssertFalse(editor.completions.open)
  }

  func testVoiceOverFindsButtonsAndItsEscapeClosesTheList() throws {
    let editor = open()
    type("co", editor)
    let list = try XCTUnwrap(panel(editor))
    XCTAssertEqual(list.list.accessibilityLabel, "3 words")
    let row = rows(list)[2]
    XCTAssertTrue(row.accessibilityTraits.contains(.button))
    XCTAssertTrue(rows(list)[0].accessibilityTraits.contains(.selected))
    XCTAssertTrue(list.accessibilityPerformEscape())
    XCTAssertFalse(editor.completions.open)
    _ = row.accessibilityActivate()
    XCTAssertEqual(editor.core.document.text(), words + "co", "a closed list gives nothing")
  }

  func testAnEditorWhoseAppDrawsTheListAddsNothing() throws {
    let editor = open(.app)
    let window = try XCTUnwrap(editor.window)
    let before = window.subviews.count
    let recognizers = editor.gestureRecognizers?.count
    type("co", editor)
    XCTAssertTrue(editor.completions.open)
    XCTAssertNil(editor.suggestionOverlay)
    XCTAssertNil(editor.keyboardTracker)
    XCTAssertEqual(window.subviews.count, before)
    XCTAssertEqual(CodeEditorView().gestureRecognizers?.count, recognizers)
  }
}

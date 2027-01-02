import CoreText
import UIKit

/// The editor behind a list it draws itself.
@MainActor
protocol SuggestionOverlayHost: AnyObject {
  var config: CompletionConfig { get }
  var theme: ThemeColors { get }
  var font: CTFont { get }
  var keyboard: Keyboard { get }

  /// The height of the app's bar on the keyboard.
  var keyboardOffset: CGFloat { get }

  /// The bottom safe area of the window, as the keyboard's guide has it.
  var bottomBar: CGFloat { get }

  var snippet: SnippetState { get }

  func wordInView() -> Bool

  /// The word in the editor's bounds: its left edge and all the rows it is on.
  func wordBox(start: Int, end: Int) -> CGRect

  func accept(_ id: Int) -> Bool

  /// Selects the next stop of the snippet. False without one.
  func nextStop() -> Bool

  /// A tap at `point` of `view` took an item, or ended a snippet.
  func tapTaken(at point: CGPoint, of view: UIView)

  /// Whether one there now is the second half of that one.
  func tapRepeats(at point: CGPoint, of view: UIView) -> Bool

  /// A list comes on the screen, where nothing may cover it.
  func listOpens()
}

/// The suggestions and the bar of a snippet, in the editor's window: over everything, and never with the focus.
@MainActor
final class SuggestionOverlay: SuggestionScreen, SuggestionPanelHost, SnippetBarHost {
  // Longer than the system moves a keyboard, for one whose end is never told.
  private static let longestRideMillis = 1000

  /// Where the editor is in its window, as the screen shows it.
  private struct Spot: Equatable {
    let editor: CGRect
    let window: CGSize
    let safe: UIEdgeInsets
  }

  private weak var editor: UIView?
  private let list: CompletionController
  private let host: any SuggestionOverlayHost
  private lazy var controller = SuggestionController(list: list, screen: self)
  private var popup: SuggestionPopup?
  private var strip: SuggestionStrip?

  /// The panel in the window, which shows while the phase is not gone.
  private(set) var panel: SuggestionPanel?

  /// The chip on the keyboard while a snippet goes on, under any list. Made when it first shows.
  private(set) var bar: SnippetBar?
  private let cover = SuggestionCover()
  private var ink: SuggestionInk?
  private var lookNow: (theme: ThemeColors, look: SuggestionLook)?

  // The box of the last frame while a popup is open, for the free width it was made in.
  private var box: CompletionBox?
  private var freeWidth: CGFloat = 0
  private var wanted: CGFloat = 0
  private var spot: Spot?

  // Compares the editor's place once per frame while a popup is open, since no view hears when a parent moves it.
  private var link: CADisplayLink?
  private var hearsApp = false

  // What leaves with the keyboard, what that took when it began to, and what to do at the end.
  private var rides: (any OnKeyboard)?
  private var ridesFrom: CGFloat = 0
  private var rideEnds: (() -> Void)?
  private var endRide: (any CompletionTask)?

  init(editor: UIView, list: CompletionController, host: any SuggestionOverlayHost) {
    self.editor = editor
    self.list = list
    self.host = host
  }

  /// The rows Page Up and Page Down move by, 0 for a strip, which has no highlight.
  var pageRows: Int { open && panel === popup ? box?.rows ?? 0 : 0 }

  func keyMoves() { controller.keyMoves() }

  func fontChanged() { controller.fontChanged() }

  /// The room that a strip which any letter can bring takes over the keyboard, or at the bottom of the window. With a
  /// popup only the bar of a snippet needs it.
  func room() -> CGFloat {
    let display = host.config.display
    if display == .app || (display == .popup && !host.snippet.active) { return 0 }
    let height = styleNow().stripHeight
    if display == .strip { return height }
    return KeyboardInset.roomOnKeyboard(host.keyboard, bar: host.bottomBar, strip: height)
  }

  private var stripShows: Bool { panel != nil && panel === strip && controller.phase != .gone }

  private var busy: Bool {
    list.open || controller.phase != .gone || host.snippet.active || bar?.shows == true
  }

  /// At the end of a frame of the editor, so the list is in the frame of its letter.
  func frame() {
    // The text is newer than the list. The frame that syncs them is on its way.
    if list.stale || !busy { return }
    let stood = stripShows
    controller.draw()
    drawBar(stood: stood)
    placeStrip()
    follow(controller.phase == .open && panel === popup)
    hearApp(controller.phase != .gone)
  }

  /// Something around the editor may have moved it. The popup goes along in the same frame.
  func editorMoved() {
    if open && !list.stale && panel === popup && spotNow() != spot { controller.draw() }
  }

  /// In the frame in which the keyboard moved.
  func keyboardChanged(from before: Keyboard) {
    let bar = host.bottomBar
    func up(_ keyboard: Keyboard) -> Bool { keyboard.rest > bar + 0.5 }
    if list.open && up(before) && !up(host.keyboard) { list.hide() }
    placeStrip()
    // A popup may have to make room for it, and the bar of a snippet comes and goes with it.
    if !stripShows || host.snippet.active { wake() }
    guard let rides else { return }
    let share = SuggestionLayout.shareLeft(host.keyboard, bar: bar, from: ridesFrom)
    if share > 0 && !up(host.keyboard) { rides.slider.sink(to: share) } else { rideOver() }
  }

  /// The editor leaves its window, or draws no list any more.
  func stop() {
    controller.stop()
    dropRide()
    bar?.vanish()
    bar?.removeFromSuperview()
    bar = nil
    panel?.removeFromSuperview()
    panel = nil
    popup = nil
    strip = nil
  }

  // SuggestionScreen

  var look: SuggestionLook? {
    guard let colors = host.theme.popup else { return nil }
    let labels = host.config.labels
    if let now = lookNow, now.theme === host.theme, now.look.labels == labels { return now.look }
    let look = SuggestionLook(colors: colors, labels: labels)
    lookNow = (host.theme, look)
    return look
  }

  var stripStands: Bool {
    switch host.config.display {
    case .strip: return true
    case .auto: return docked
    case .popup, .app: return false
    }
  }

  private var docked: Bool { KeyboardInset.docked(host.keyboard, bar: host.bottomBar) }

  var chipWaits: Bool { look != nil && chip(stripOpen: false) != nil }

  // What the chip of a snippet says, nil without one.
  private func chip(stripOpen: Bool) -> SnippetChip? {
    let snippet = host.snippet
    if !snippet.active { return nil }
    return .of(snippet, display: host.config.display, docked: docked, stripOpen: stripOpen)
  }

  func wordInView() -> Bool { host.wordInView() }

  func show(_ frame: SuggestionFrame) -> Bool {
    guard let window = editor?.window, let look else { return false }
    if frame.opens {
      box = nil
      host.listOpens()
    }
    let ink = frame.opens ? inkNow() : ink ?? inkNow()
    self.ink = ink
    return frame.strip ? showStrip(window, frame, look, ink) : showPopup(window, frame, look, ink)
  }

  private func styleNow() -> SuggestionStyle {
    let scale = UIFontMetrics.default.scaledValue(for: 100, compatibleWith: editor?.traitCollection) / 100
    return SuggestionStyle(fontSize: CTFontGetSize(host.font), textScale: scale, touch: list.byTouch)
  }

  // The same fonts and sizes keep the texts measured for the last list.
  private func inkNow() -> SuggestionInk {
    let style = styleNow()
    if let ink, ink.style == style, ink.font === host.font { return ink }
    return SuggestionInk(style: style, font: host.font)
  }

  private func showPopup(
    _ window: UIWindow, _ frame: SuggestionFrame, _ look: SuggestionLook, _ ink: SuggestionInk
  ) -> Bool {
    guard let editor else { return false }
    let popup = popup ?? SuggestionPopup(host: self)
    self.popup = popup
    let state = list.current
    let word = Self.shown(host.wordBox(start: state.start, end: state.end), of: editor)
    // The chip of a snippet stays free.
    let area = freeArea(window, offset: (docked ? host.keyboardOffset : 0) + (chipWaits ? ink.style.stripHeight : 0))
    // Turned or with another size, the window gives the list another place.
    if area.right - area.left != freeWidth { box = nil }
    freeWidth = area.right - area.left
    if frame.changed { wanted = popup.width(ink, frame.message, list.head()) }
    let row = ink.style.rowHeight
    let fit = CompletionBox.fit(
      CompletionSpace(
        wordX: Double(word.minX), lineTop: Double(word.minY), lineBottom: Double(word.maxY), left: Double(area.left),
        top: Double(area.top), right: Double(area.right), bottom: Double(area.bottom), rowHeight: Double(row),
        width: Double(wanted), labelInset: Double(SuggestionRow.labelInset(ink)),
        rows: frame.message == nil ? frame.count : 1, side: box?.side ?? .unplaced, lastWidth: box?.width ?? 0))
    if fit.height == 0 { return false }
    box = fit
    spot = spotNow()
    let scale = max(1, editor.traitCollection.displayScale)
    func pixels(_ length: Double) -> CGFloat { (CGFloat(length) * scale).rounded() / scale }
    let height = CGFloat(fit.rows) * row
    let below = fit.side == .below
    // The edge at the line is on a whole pixel, and the rows count from there.
    let top = below ? pixels(fit.y) : pixels(fit.y + fit.height) - height
    let rows = CGRect(x: pixels(fit.x), y: top, width: pixels(fit.width), height: height)
    let enters = frame.enters || panel !== popup
    attach(popup, to: window, inFront: frame.opens)
    if frame.opens { popup.open(ink) }
    popup.show(frame, look, name: name(frame, look), box: rows)
    if enters {
      let edge = SuggestionPopup.edge
      popup.grow(from: CGPoint(x: word.minX - rows.minX + edge, y: below ? 0 : height + 2 * edge))
      popup.enter()
    }
    return true
  }

  private func showStrip(
    _ window: UIWindow, _ frame: SuggestionFrame, _ look: SuggestionLook, _ ink: SuggestionInk
  ) -> Bool {
    let strip = strip ?? SuggestionStrip(host: self)
    self.strip = strip
    let enters = (frame.enters || panel !== strip) && bar?.shows != true
    dropRide()
    attach(strip, to: window, inFront: frame.opens)
    if frame.opens { strip.open(ink) }
    let safe = window.safeAreaInsets
    UIView.performWithoutAnimation {
      strip.show(
        frame, look, name: name(frame, look), width: window.bounds.width, cutLeft: safe.left, cutRight: safe.right)
    }
    placeStrip()
    if enters { strip.enter() } else if frame.enters { strip.stand() }
    return true
  }

  // `stood`: the chips of a list were on the screen until now, so the bar takes their place without a motion.
  private func drawBar(stood: Bool) {
    let stripOpen = stripShows && controller.phase == .open
    if let says = chip(stripOpen: stripOpen), let look, let window = editor?.window {
      let text = says == .done ? look.labels.done : look.labels.next
      return showBar(window, text, look.colors, enters: !stood)
    }
    guard let bar, bar.shows else { return }
    if stripOpen {
      if rides === bar { dropRide() }
      bar.vanish()
    } else if !bar.leaves && rides !== bar {
      leave(bar) { [weak bar] in bar?.vanish() }
    }
  }

  private func showBar(_ window: UIWindow, _ text: String, _ colors: PopupColors, enters: Bool) {
    let bar = bar ?? SnippetBar(host: self)
    self.bar = bar
    let comes = !bar.shows || bar.leaves || rides === bar
    if rides === bar { dropRide() }
    let safe = window.safeAreaInsets
    UIView.performWithoutAnimation {
      let holder = holder(in: window)
      if !bar.shows || bar.superview !== holder {
        // Under a popup, which can reach down to it.
        if let panel, panel.shows, panel.superview === holder {
          holder.insertSubview(bar, belowSubview: panel)
        } else {
          holder.addSubview(bar)
        }
        cover.stayInFront()
        bar.isHidden = false
      }
      bar.show(text, colors, styleNow(), width: window.bounds.width, cutLeft: safe.left, cutRight: safe.right)
    }
    if comes { if enters { bar.enter() } else { bar.stand() } }
  }

  private func name(_ frame: SuggestionFrame, _ look: SuggestionLook) -> String {
    frame.message == nil ? look.labels.count(frame.count) : ""
  }

  // On the keyboard and the app's bar, or over the bottom safe area. A move of the keyboard lays nothing out.
  private func placeStrip() {
    for panel in [strip, bar] as [OverlayPanel?] {
      guard let panel, panel.shows, let window = panel.window else { continue }
      let bottom = freeArea(window, offset: host.keyboardOffset).bottom
      let size = panel.bounds.size
      UIView.performWithoutAnimation { panel.center = CGPoint(x: size.width / 2, y: bottom - size.height / 2) }
    }
  }

  private func freeArea(_ window: UIWindow, offset: CGFloat) -> SuggestionArea {
    let size = window.bounds.size
    let insets = window.safeAreaInsets
    let safe = SuggestionArea(
      left: insets.left, top: insets.top, right: size.width - insets.right, bottom: size.height - host.bottomBar)
    return SuggestionLayout.freeArea(safe: safe, height: size.height, keyboard: host.keyboard, offset: offset)
  }

  // One list at a time is in the window. The app may have put a Modal into it since the last list.
  private func attach(_ next: SuggestionPanel, to window: UIWindow, inFront: Bool) {
    if panel !== next {
      panel?.vanish()
      panel?.removeFromSuperview()
      panel = next
    }
    UIView.performWithoutAnimation {
      if next.window !== window || inFront { holder(in: window).addSubview(next) }
      cover.stayInFront()
      next.isHidden = false
    }
  }

  // VoiceOver skips what is beside a presented screen, so the list goes into the view that holds that screen.
  private func holder(in window: UIWindow) -> UIView {
    var responder: UIResponder? = editor
    while let next = responder, !(next is UIViewController) { responder = next.next }
    var controller = responder as? UIViewController
    while let parent = controller?.parent { controller = parent }
    guard let controller, controller.presentingViewController != nil,
      let container = controller.presentationController?.containerView, container.window === window,
      container.convert(container.bounds, to: nil) == window.bounds
    else { return window }
    return container
  }

  func stays() { strip?.hold() }

  func close(_ done: @escaping () -> Void) {
    guard let panel else { return done() }
    leave(panel, done)
  }

  // What stands on a keyboard that goes down goes with it.
  private func leave(_ panel: OverlayPanel, _ done: @escaping () -> Void) {
    let bar = host.bottomBar
    let keyboard = host.keyboard
    guard let standing = panel as? any OnKeyboard, keyboard.rest <= bar + 0.5, keyboard.now > bar + 0.5 else {
      return panel.leave(done)
    }
    rideOver()
    rides = standing
    ridesFrom = keyboard.now
    rideEnds = done
    endRide = schedule(after: Self.longestRideMillis) { [weak self] in self?.rideOver() }
  }

  private func rideOver() {
    let done = rideEnds
    dropRide()
    done?()
  }

  private func dropRide() {
    endRide?.cancel()
    endRide = nil
    rides = nil
    ridesFrom = 0
    rideEnds = nil
  }

  func vanish() {
    // A popup that fades out does not stop the bar on its way down.
    if let rides, rides === strip { dropRide() }
    follow(false)
    hearApp(false)
    panel?.vanish()
  }

  // Of low priority, so it waits for the letter that VoiceOver says.
  func say(_ text: String) {
    let spoken = NSAttributedString(
      string: text, attributes: [.accessibilitySpeechAnnouncementPriority: UIAccessibilityPriority.low])
    UIAccessibility.post(notification: .announcement, argument: spoken)
  }

  func schedule(after millis: Int, _ task: @escaping @MainActor () -> Void) -> any CompletionTask {
    DispatchWorkItem.onMain(after: millis, task)
  }

  func wake() {
    if busy { editor?.setNeedsLayout() }
  }

  // The editor's place

  private func follow(_ on: Bool) {
    if on == (link != nil) { return }
    link?.invalidate()
    link = nil
    if !on { return }
    let link = CADisplayLink(target: self, selector: #selector(tick))
    link.add(to: .main, forMode: .common)
    self.link = link
  }

  // The link keeps this object, so it ends with the editor even when nobody said so.
  @objc private func tick() {
    if editor?.window == nil { return follow(false) }
    editorMoved()
  }

  private func spotNow() -> Spot? {
    guard let editor, let window = editor.window else { return nil }
    return Spot(
      editor: Self.shown(editor.bounds, of: editor), window: window.bounds.size, safe: window.safeAreaInsets)
  }

  /// A rect of a view in its window. A parent that is animated counts as far as it got on the screen, while the others
  /// count with what this frame gave them.
  static func shown(_ rect: CGRect, of view: UIView) -> CGRect {
    var rect = rect
    var view = view
    while let parent = view.superview {
      let model = view.layer
      let moves = !(model.animationKeys() ?? []).isEmpty
      let layer = moves ? model.presentation() ?? model : model
      rect = layer.convert(rect, to: layer.superlayer)
      view = parent
    }
    return rect
  }

  // The app

  private func hearApp(_ on: Bool) {
    if on == hearsApp { return }
    hearsApp = on
    let center = NotificationCenter.default
    if !on {
      controller.appReturns()
      return center.removeObserver(self)
    }
    let scene = editor?.window?.windowScene
    center.addObserver(self, selector: #selector(appPauses), name: UIScene.willDeactivateNotification, object: scene)
    center.addObserver(self, selector: #selector(appReturns), name: UIScene.didActivateNotification, object: scene)
    center.addObserver(
      self, selector: #selector(appLeaves), name: UIScene.didEnterBackgroundNotification, object: scene)
  }

  @objc private func appPauses() { controller.appPauses() }
  @objc private func appReturns() { controller.appReturns() }

  @objc private func appLeaves() {
    controller.appReturns()
    list.hide()
  }

  // SuggestionPanelHost

  var open: Bool { list.open && controller.phase == .open }

  func row(at index: Int) -> CompletionRow? { list.row(at: index) }

  func accept(_ id: Int) -> Bool { open && host.accept(id) }

  func tapTaken(at point: CGPoint, of panel: OverlayPanel) {
    guard let holder = panel.superview else { return }
    host.tapTaken(at: point, of: panel)
    cover.show(in: holder, at: panel.convert(point, to: holder))
  }

  func tapRepeats(at point: CGPoint, of panel: UIView) -> Bool { host.tapRepeats(at: point, of: panel) }

  func next() -> Bool { host.nextStop() }

  var goesOn: Bool { host.snippet.active }

  func hover(_ index: Int) { controller.hover(index) }

  func pointerDown(mouse: Bool) { list.pointerDown(mouse: mouse) }

  func escape() -> Bool {
    if !open { return false }
    list.hide()
    return true
  }

  func windowChanged() { wake() }
}

import UIKit

@MainActor
protocol SuggestionPanelHost: AnyObject {
  /// An item can be taken now, and not from a list that only waits to leave.
  var open: Bool { get }
  func row(at index: Int) -> CompletionRow?

  /// False when nothing was accepted.
  func accept(_ id: Int) -> Bool

  /// A tap at `point` of `panel` took a row, and its second half is not for the text.
  func tapTaken(at point: CGPoint, of panel: SuggestionPanel)

  /// A mouse moved over the row at `index`.
  func hover(_ index: Int)
  func pointerDown(mouse: Bool)

  /// A screen reader sends the list away.
  func escape() -> Bool

  /// The window has another size or other safe areas than the list was placed in, or the view that held the list left it.
  func windowChanged()
}

/// A list that leaves the keyboard and the focus where they are.
private final class SuggestionList: UICollectionView {
  override var canBecomeFirstResponder: Bool { false }
}

/// What the popup and the strip share: a list that reuses its rows, every touch on it, and its motions. It never fades
/// or moves itself but its `body`, since UIKit gives no touches to a view with an alpha of 0.
class SuggestionPanel: UIView, UICollectionViewDataSource, UICollectionViewDelegate, SuggestionPressHost,
  TouchWatchHost
{
  private static let cell = "row"

  // A finger that catches a list on the move takes nothing.
  private static let catchTime: CFTimeInterval = 0.05

  /// What moves in and out.
  let body = UIView()
  // Fades the edges with more behind them. The list scrolls inside of it.
  let shade = UIView()
  let list: UICollectionView
  // A finger or VoiceOver can hold the panel for longer than its editor lasts.
  private(set) weak var host: (any SuggestionPanelHost)?
  let chips: Bool

  private(set) var ink: SuggestionInk?
  private(set) var look: SuggestionLook?
  private(set) var count = 0
  private(set) var selected = -1
  private(set) var message: String?
  private var pressed = -1

  private lazy var press = SuggestionPress(host: self)
  private lazy var haptic = UIImpactFeedbackGenerator(style: .light)
  private lazy var fade = CAGradientLayer()

  // Where the mouse was last in the window, so that one that rests while the rows move under it does nothing.
  private var mouse: CGPoint?
  private var scrolledAt: CFTimeInterval = 0

  // Where the last finger or button went up.
  private var liftedAt = CGPoint.zero

  // Counts the motions out, so the end of one that was cut short does nothing.
  private var leaving = 0
  private var leaves = false
  private var end: (any CompletionTask)?

  init(host: any SuggestionPanelHost, chips: Bool, layout: UICollectionViewLayout) {
    self.host = host
    self.chips = chips
    list = SuggestionList(frame: .zero, collectionViewLayout: layout)
    super.init(frame: .zero)
    isHidden = true
    for view in [self, body, shade, list] { view.semanticContentAttribute = .forceLeftToRight }
    list.register(SuggestionRow.self, forCellWithReuseIdentifier: Self.cell)
    list.dataSource = self
    list.delegate = self
    list.backgroundColor = .clear
    list.contentInsetAdjustmentBehavior = .never
    list.showsVerticalScrollIndicator = !chips
    list.showsHorizontalScrollIndicator = false
    // A second view that scrolls to its top turns the status bar tap of the page off.
    list.scrollsToTop = false
    list.allowsSelection = false
    list.allowsFocus = false
    // The press has its own delay, and a row made ahead would keep a highlight that is over.
    list.delaysContentTouches = false
    list.isPrefetchingEnabled = false
    if #available(iOS 26.0, *) {
      for effect in [list.topEdgeEffect, list.bottomEdgeEffect, list.leftEdgeEffect, list.rightEdgeEffect] {
        effect.isHidden = true
      }
    }
    list.accessibilityContainerType = .list
    shade.addSubview(list)
    body.addSubview(shade)
    addSubview(body)
    addGestureRecognizer(TouchWatch(host: self))
    if !chips {
      let hover = UIHoverGestureRecognizer(target: self, action: #selector(hovers(_:)))
      // A pencil over the glass highlights nothing.
      hover.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.indirectPointer.rawValue)]
      addGestureRecognizer(hover)
    }
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  // For the popup and the strip

  /// How far from an edge a row has to end to be clear of what fades there.
  var fadeLength: CGFloat { 0 }

  /// The items that are laid out now.
  var laidOut: Int { count }

  var leaveMillis: Int { 0 }

  /// The item under a point of the list.
  func index(at point: CGPoint) -> IndexPath? { list.indexPathForItem(at: point) }

  /// Another list takes its sizes.
  func styled(_ ink: SuggestionInk) {}

  func moveIn(fromHere: Bool) {}
  func moveOut(_ end: @escaping @MainActor () -> Void) {}

  /// Cannot be seen any more, and still takes the touches.
  func hide() {}

  /// Ends a motion and looks as an open list does.
  func rest() {}

  // The list

  func open(_ ink: SuggestionInk) {
    press.cancel()
    list.isScrollEnabled = true
    mouse = nil
    if ink === self.ink { return }
    self.ink = ink
    styled(ink)
  }

  /// Ends each scroll and lets none begin, until the next list.
  func hold() {
    list.isScrollEnabled = false
    list.setContentOffset(list.contentOffset, animated: false)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { host?.windowChanged() }
  }

  /// Takes the frame's rows. `name` is the list's name for a screen reader.
  func take(_ frame: SuggestionFrame, _ look: SuggestionLook, name: String) {
    if !frame.changed { return }
    self.look = look
    count = frame.count
    selected = frame.selected
    message = frame.message
    if frame.onlyHighlight { repaint() } else { list.reloadData() }
    list.accessibilityLabel = name
  }

  // The rows that show take the highlight and the press as they are now.
  private func repaint() {
    for path in list.indexPathsForVisibleItems {
      guard let row = list.cellForItem(at: path) as? SuggestionRow else { continue }
      row.paint(selected: path.item == selected, pressed: row.item >= 0 && row.item == pressed)
    }
  }

  func collectionView(_ collectionView: UICollectionView, numberOfItemsInSection section: Int) -> Int {
    message == nil ? laidOut : 1
  }

  func collectionView(_ collectionView: UICollectionView, cellForItemAt indexPath: IndexPath) -> UICollectionViewCell {
    let cell = collectionView.dequeueReusableCell(withReuseIdentifier: Self.cell, for: indexPath)
    guard let view = cell as? SuggestionRow, let look, let ink else { return cell }
    if message == nil, let row = host?.row(at: indexPath.item) {
      view.show(
        row, look, ink, chip: chips, selected: indexPath.item == selected, pressed: row.id == pressed)
    } else {
      view.show(message: message ?? "", look, ink, chip: chips)
    }
    view.onTake = { [weak self] id in _ = self?.host?.accept(id) }
    return cell
  }

  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    if scrollView.isDragging || scrollView.isDecelerating {
      press.cancel()
      scrolledAt = CACurrentMediaTime()
    }
    shadeEdges()
  }

  /// Fades each edge that has more of the list behind it, and not over the highlighted row.
  func shadeEdges() {
    let size = shade.bounds.size
    let length = chips ? size.width : size.height
    let at = chips ? list.contentOffset.x : list.contentOffset.y
    let whole = chips ? list.contentSize.width : list.contentSize.height
    var above: CGFloat?
    var below: CGFloat?
    if selected >= 0, let row = list.layoutAttributesForItem(at: IndexPath(item: selected, section: 0))?.frame {
      above = row.minY - at
      below = at + length - row.maxY
    }
    let start = SuggestionLayout.fade(hidden: at, length: fadeLength, highlight: above)
    let end = SuggestionLayout.fade(hidden: whole - at - length, length: fadeLength, highlight: below)
    if (start == 0 && end == 0) || length <= 0 {
      if shade.layer.mask != nil { shade.layer.mask = nil }
      return
    }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    fade.frame = shade.bounds
    fade.startPoint = .zero
    fade.endPoint = chips ? CGPoint(x: 1, y: 0) : CGPoint(x: 0, y: 1)
    let clear = CGColor(gray: 0, alpha: 0)
    let solid = CGColor(gray: 0, alpha: 1)
    fade.colors = [start > 0 ? clear : solid, solid, solid, end > 0 ? clear : solid]
    fade.locations = [0, NSNumber(value: start / length), NSNumber(value: 1 - end / length), 1]
    if shade.layer.mask !== fade { shade.layer.mask = fade }
    CATransaction.commit()
  }

  // Motion

  /// Moves in, from where it is when it was on its way out.
  func enter() {
    let fromHere = leaves
    stopLeaving()
    if UIAccessibility.isReduceMotionEnabled { rest() } else { moveIn(fromHere: fromHere) }
  }

  /// Moves out, then calls `done`. It takes the touches until then, also when nothing moves.
  func leave(_ done: @escaping () -> Void) {
    press.cancel()
    leaving += 1
    leaves = true
    let mine = leaving
    let end: @MainActor () -> Void = { [weak self] in
      guard let self, leaves, leaving == mine else { return }
      done()
    }
    if !UIAccessibility.isReduceMotionEnabled { return moveOut(end) }
    hide()
    self.end = DispatchWorkItem.onMain(after: leaveMillis, end)
  }

  /// Off the screen at once.
  func vanish() {
    stopLeaving()
    press.cancel()
    list.setContentOffset(list.contentOffset, animated: false)
    isHidden = true
    rest()
  }

  private func stopLeaving() {
    leaves = false
    end?.cancel()
    end = nil
  }

  /// As the web's ease-out. An animation around the editor has no say in its time.
  static func animate(_ millis: Int, _ change: @escaping () -> Void, done: (@MainActor () -> Void)? = nil) {
    UIView.animate(
      withDuration: Double(millis) / 1000, delay: 0,
      options: [
        .curveEaseOut, .beginFromCurrentState, .allowUserInteraction, .overrideInheritedDuration,
        .overrideInheritedCurve,
      ], animations: change, completion: { _ in done?() })
  }

  // Touches

  func touchDown(_ touch: UITouch, _ event: UIEvent, _ watch: TouchWatch) {
    if watch.count > 1 { return }
    let mouse = touch.type == .indirectPointer
    host?.pointerDown(mouse: mouse)
    let caught = CACurrentMediaTime() - scrolledAt < Self.catchTime
    var id = -1
    if host?.open == true && !caught && !event.buttonMask.contains(.secondary) {
      id = row(under: touch)?.item ?? -1
    }
    if id >= 0 { haptic.prepare() }
    press.down(Self.pointer(touch), id: id, at: touch.location(in: nil), mouse: mouse)
  }

  func touchMoved(_ touch: UITouch) {
    press.move(Self.pointer(touch), to: touch.location(in: nil))
  }

  func touchUp(_ touch: UITouch, cancelled: Bool, _ watch: TouchWatch) {
    liftedAt = touch.location(in: self)
    if cancelled { press.cancel() } else { press.up(Self.pointer(touch)) }
  }

  private static func pointer(_ touch: UITouch) -> Int { Int(bitPattern: ObjectIdentifier(touch)) }

  private func row(under touch: UITouch) -> SuggestionRow? {
    index(at: touch.location(in: list)).flatMap { list.cellForItem(at: $0) as? SuggestionRow }
  }

  @objc private func hovers(_ hover: UIHoverGestureRecognizer) {
    if hover.state != .began && hover.state != .changed { return }
    let point = hover.location(in: nil)
    let moved = mouse != nil && mouse != point
    mouse = point
    if moved && message == nil, let path = index(at: hover.location(in: list)) { host?.hover(path.item) }
  }

  func schedule(after millis: Int, _ task: @escaping @MainActor () -> Void) -> any CompletionTask {
    DispatchWorkItem.onMain(after: millis, task)
  }

  func showPressed(_ id: Int) {
    pressed = id
    repaint()
  }

  func take(_ id: Int) {
    if host?.accept(id) != true { return }
    haptic.impactOccurred()
    host?.tapTaken(at: liftedAt, of: self)
  }

  override func accessibilityPerformEscape() -> Bool { host?.escape() ?? false }
}

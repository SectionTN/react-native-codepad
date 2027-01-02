import UIKit

@MainActor
protocol SnippetBarHost: AnyObject {
  func pointerDown(mouse: Bool)

  /// Whether a press at `point` of `panel` is the second half of a double tap that took an item of the list.
  func tapRepeats(at point: CGPoint, of panel: UIView) -> Bool

  /// Goes to the next stop. False when there was none to go to.
  func next() -> Bool

  /// The snippet has more stops.
  var goesOn: Bool { get }

  /// A tap at `point` of `panel` ended the snippet, and its second half is not for the text.
  func tapTaken(at point: CGPoint, of panel: OverlayPanel)

  /// The window has another size or other safe areas, or the view that held the bar left it.
  func windowChanged()
}

/// The strip with one chip, which goes to the next stop of a snippet while a keyboard is on the screen.
final class SnippetBar: OverlayPanel, OnKeyboard, SuggestionPressHost, TouchWatchHost {
  /// The button, one that VoiceOver finds and a finger presses through the bar.
  private final class Chip: UIView {
    private static let space: CGFloat = 15
    let label = UILabel()
    var onPress: (() -> Bool)?

    init() {
      super.init(frame: .zero)
      layer.cornerRadius = SuggestionRow.chipRound
      layer.borderWidth = 1
      label.textAlignment = .center
      label.lineBreakMode = .byTruncatingTail
      addSubview(label)
      isAccessibilityElement = true
      accessibilityTraits = .button
    }

    required init?(coder: NSCoder) {
      fatalError("init(coder:) is not supported")
    }

    func show(_ text: String, size: CGFloat) {
      if label.font.pointSize != size { label.font = .systemFont(ofSize: size) }
      if label.text == text { return }
      label.text = text
      accessibilityLabel = text
    }

    func width(most: CGFloat) -> CGFloat {
      let wanted = label.sizeThatFits(CGSize(width: CGFloat.greatestFiniteMagnitude, height: 100)).width.rounded(.up)
      return min(max(wanted + 2 * Self.space, SuggestionRow.minChip), max(SuggestionRow.minChip, most))
    }

    func paint(_ colors: PopupColors, pressed: Bool) {
      layer.borderColor = colors.border
      backgroundColor = pressed ? UIColor(cgColor: colors.selected) : .clear
      label.textColor = UIColor(cgColor: pressed ? colors.selectedForeground : colors.foreground)
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      label.frame = bounds.insetBy(dx: Self.space, dy: 0)
    }

    override func accessibilityActivate() -> Bool { onPress?() ?? false }
  }

  // VoiceOver can hold the bar for longer than its editor lasts.
  private weak var host: (any SnippetBarHost)?
  let slider = StripSlider()
  private let chip = Chip()
  private var colors: PopupColors?
  private var pressed = false
  private var liftedAt = CGPoint.zero
  private lazy var press = SuggestionPress(host: self)
  private lazy var haptic = UIImpactFeedbackGenerator(style: .light)

  init(host: any SnippetBarHost) {
    self.host = host
    super.init(body: slider)
    clipsToBounds = true
    autoresizingMask = [.flexibleWidth, .flexibleTopMargin]
    chip.semanticContentAttribute = .forceLeftToRight
    chip.onPress = { [weak self] in self?.next() ?? false }
    slider.addSubview(chip)
    addGestureRecognizer(TouchWatch(host: self))
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  /// Draws the chip on a strip over `width` points, of which a notch takes `cutLeft` and `cutRight`.
  func show(
    _ text: String, _ colors: PopupColors, _ style: SuggestionStyle, width: CGFloat, cutLeft: CGFloat, cutRight: CGFloat
  ) {
    slider.paint(colors)
    self.colors = colors
    chip.show(text, size: style.labelSize)
    paint()
    slider.cut(left: cutLeft, right: cutRight)
    let size = CGSize(width: width, height: style.stripHeight)
    if bounds.size != size { bounds = CGRect(origin: .zero, size: size) }
    slider.fill(self)
    let insets = slider.insets
    let most = chip.width(most: width - insets.left - insets.right)
    chip.frame = CGRect(x: insets.left, y: insets.top, width: most, height: style.chipHeight)
  }

  private func next() -> Bool {
    // Not while it moves out, when there is nothing left to go to.
    if !shows || leaves || host?.next() != true { return false }
    haptic.impactOccurred()
    return true
  }

  private func paint() {
    if let colors { chip.paint(colors, pressed: pressed) }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { host?.windowChanged() }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    if slider.fits(self) { return }
    slider.fill(self)
    host?.windowChanged()
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    if shows && !slider.fits(self) { host?.windowChanged() }
  }

  override var leaveMillis: Int { StripSlider.slideMillis }
  override func moveIn(fromHere: Bool) { slider.moveIn(fromHere: fromHere) }
  override func moveOut(_ end: @escaping () -> Void) { slider.moveOut(end) }
  override func hide() { slider.sink(to: 0) }
  override func rest() { slider.sink(to: 1) }
  override func dropPress() { press.cancel() }

  // Touches

  func touchDown(_ touch: UITouch, _ event: UIEvent, _ watch: TouchWatch) {
    if watch.count > 1 { return }
    host?.pointerDown(mouse: touch.type == .indirectPointer)
    let point = touch.location(in: self)
    // The space above and below the chip counts for it.
    let on = point.x >= chip.frame.minX && point.x <= chip.frame.maxX && !event.buttonMask.contains(.secondary)
    let takes = on && !leaves && host?.tapRepeats(at: point, of: self) == false
    if takes { haptic.prepare() }
    press.down(Self.pointer(touch), id: takes ? 0 : -1, at: touch.location(in: nil), atOnce: true)
  }

  func touchMoved(_ touch: UITouch) {
    press.move(Self.pointer(touch), to: touch.location(in: nil))
  }

  func touchUp(_ touch: UITouch, cancelled: Bool, _ watch: TouchWatch) {
    liftedAt = touch.location(in: self)
    if cancelled { press.cancel() } else { press.up(Self.pointer(touch)) }
  }

  func schedule(after millis: Int, _ task: @escaping @MainActor () -> Void) -> any CompletionTask {
    DispatchWorkItem.onMain(after: millis, task)
  }

  func showPressed(_ id: Int) {
    pressed = id >= 0
    paint()
  }

  func take(_ id: Int) {
    if !next() || host?.goesOn == true { return }
    // The bar slides out from under the finger, and a second tap there is meant for nothing behind it.
    host?.tapTaken(at: liftedAt, of: self)
  }
}

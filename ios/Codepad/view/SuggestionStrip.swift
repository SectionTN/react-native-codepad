import UIKit

/// One row of chips, each as wide as its text.
private final class ChipLayout: UICollectionViewLayout {
  var insets = UIEdgeInsets.zero
  var space: CGFloat = 0
  var height: CGFloat = 0
  /// Between the insets.
  var room: CGFloat = 0
  var width: (Int) -> CGFloat = { _ in 0 }
  private var chips: [UICollectionViewLayoutAttributes] = []
  private var end: CGFloat = 0

  override func prepare() {
    super.prepare()
    chips = []
    end = insets.left
    for item in 0..<(collectionView?.numberOfItems(inSection: 0) ?? 0) {
      if item > 0 { end += space }
      let chip = UICollectionViewLayoutAttributes(forCellWith: IndexPath(item: item, section: 0))
      chip.frame = CGRect(x: end, y: insets.top, width: width(item), height: height)
      chips.append(chip)
      end = chip.frame.maxX
    }
  }

  override var collectionViewContentSize: CGSize {
    CGSize(width: end + insets.right, height: insets.top + height + insets.bottom)
  }

  override func layoutAttributesForElements(in rect: CGRect) -> [UICollectionViewLayoutAttributes]? {
    chips.filter { $0.frame.intersects(rect) }
  }

  override func layoutAttributesForItem(at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
    chips.indices.contains(indexPath.item) ? chips[indexPath.item] : nil
  }
}

/// The list on top of the keyboard: one row of chips that scrolls sideways.
final class SuggestionStrip: SuggestionPanel {
  private static let slideMillis = 160
  private static let space: CGFloat = 5
  private static let chipSpace: CGFloat = 6
  private static let maxChip: CGFloat = 420
  private static let end: CGFloat = 10
  private static let fade: CGFloat = 24

  // The chips are measured this many at a time, so a long list costs a letter no more than a short one.
  private static let block = 100

  private let layout: ChipLayout
  private let line = UIView()
  private var measured = SuggestionStrip.block

  // What a notch takes at the sides. The strip fills it, and its chips start behind it.
  private var cutLeft: CGFloat = 0
  private var cutRight: CGFloat = 0

  init(host: any SuggestionPanelHost) {
    layout = ChipLayout()
    layout.space = Self.chipSpace
    super.init(host: host, chips: true, layout: layout)
    layout.width = { [weak self] in self?.width(ofChip: $0) ?? 0 }
    // The body slides inside the panel, which cuts it, so the strip never shows over the app's own bar under it.
    clipsToBounds = true
    autoresizingMask = [.flexibleWidth, .flexibleTopMargin]
    body.addSubview(line)
    // Of two recognizers for a wheel one can end the other, so the list leaves it to this one.
    list.panGestureRecognizer.allowedScrollTypesMask = .continuous
    let wheel = UIPanGestureRecognizer(target: self, action: #selector(wheels(_:)))
    wheel.allowedScrollTypesMask = .discrete
    wheel.allowedTouchTypes = []
    addGestureRecognizer(wheel)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  override var fadeLength: CGFloat { Self.fade }
  override var laidOut: Int { min(count, measured) }
  override var leaveMillis: Int { Self.slideMillis }

  // A message takes all there is.
  private func width(ofChip index: Int) -> CGFloat {
    guard message == nil, let ink, let look, let row = host?.row(at: index) else { return layout.room }
    return SuggestionRow.chipWidth(row, look, ink, most: min(Self.maxChip, layout.room))
  }

  // The space above and below a chip counts for it.
  override func index(at point: CGPoint) -> IndexPath? {
    list.indexPathForItem(at: CGPoint(x: point.x, y: list.bounds.midY))
  }

  /// Draws the chips over `width` points, of which a notch takes `cutLeft` and `cutRight`.
  func show(
    _ frame: SuggestionFrame, _ look: SuggestionLook, name: String, width: CGFloat, cutLeft: CGFloat, cutRight: CGFloat
  ) {
    guard let ink else { return }
    if look !== self.look {
      body.backgroundColor = UIColor(cgColor: look.colors.background)
      line.backgroundColor = UIColor(cgColor: look.colors.border)
    }
    if frame.fresh { measured = Self.block }
    take(frame, look, name: name)
    self.cutLeft = cutLeft
    self.cutRight = cutRight
    let insets = UIEdgeInsets(top: Self.space, left: Self.end + cutLeft, bottom: Self.space, right: Self.end + cutRight)
    let room = max(0, width - insets.left - insets.right)
    // A chip is as wide as the window lets it, so a turn gives it another width.
    if layout.insets != insets || layout.height != ink.style.chipHeight || layout.room != room {
      layout.insets = insets
      layout.height = ink.style.chipHeight
      layout.room = room
      layout.invalidateLayout()
    }
    bounds = CGRect(x: 0, y: 0, width: width, height: ink.style.stripHeight)
    lay()
    if frame.fresh { list.setContentOffset(.zero, animated: false) }
    list.layoutIfNeeded()
    shadeEdges()
  }

  private func lay() {
    body.bounds = bounds
    body.center = CGPoint(x: bounds.midX, y: bounds.midY)
    line.frame = CGRect(x: 0, y: 0, width: bounds.width, height: 1)
    shade.frame = bounds
    list.frame = shade.bounds
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    // The window made it wider or narrower.
    if body.bounds.width == bounds.width { return }
    lay()
    host?.windowChanged()
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    guard !isHidden, let safe = window?.safeAreaInsets, safe.left != cutLeft || safe.right != cutRight else { return }
    host?.windowChanged()
  }

  override func scrollViewDidScroll(_ scrollView: UIScrollView) {
    super.scrollViewDidScroll(scrollView)
    // A list that waits to leave has only the rows it read.
    if host?.open != true || measured >= count { return }
    if list.contentOffset.x + 2 * list.bounds.width < list.contentSize.width { return }
    measured += Self.block
    list.reloadData()
  }

  // A wheel that turns up or down moves the chips too.
  @objc func wheels(_ wheel: UIPanGestureRecognizer) {
    let by = wheel.translation(in: self)
    wheel.setTranslation(.zero, in: self)
    if !list.isScrollEnabled { return }
    let most = max(0, list.contentSize.width - list.bounds.width)
    list.contentOffset.x = min(max(list.contentOffset.x - (abs(by.y) > abs(by.x) ? by.y : by.x), 0), most)
  }

  /// Leaves with the keyboard: only `share` of it still shows.
  func sink(to share: CGFloat) {
    body.layer.removeAllAnimations()
    body.transform = CGAffineTransform(translationX: 0, y: (1 - share) * bounds.height)
  }

  override func moveIn(fromHere: Bool) {
    if !fromHere { UIView.performWithoutAnimation { hide() } }
    Self.animate(Self.slideMillis, { [body] in body.transform = .identity })
  }

  override func moveOut(_ end: @escaping @MainActor () -> Void) {
    let down = CGAffineTransform(translationX: 0, y: bounds.height)
    Self.animate(Self.slideMillis, { [body] in body.transform = down }, done: end)
  }

  override func hide() { sink(to: 0) }
  override func rest() { sink(to: 1) }
}

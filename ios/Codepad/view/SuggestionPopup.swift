import UIKit

/// The list at the word: rows with a highlight, below or above its line.
final class SuggestionPopup: SuggestionPanel {
  private static let openMillis = 120
  private static let closeMillis = 80
  private static let glideMillis = 90
  private static let small: CGFloat = 0.96
  private static let round: CGFloat = 8

  /// The edge around the rows, outside the box the core gives.
  static let edge: CGFloat = 1

  // Behind the rows, whose texts change their colors at once while it glides. It scrolls with them.
  private let light = UIView()
  private var lit = -1
  private var rowsHeight: CGFloat = 0

  // Where the word is, from the middle of the popup.
  private var word = CGPoint.zero

  private let layout: UICollectionViewFlowLayout

  init(host: any SuggestionPanelHost) {
    layout = UICollectionViewFlowLayout()
    layout.minimumInteritemSpacing = 0
    layout.minimumLineSpacing = 0
    super.init(host: host, chips: false, layout: layout)
    body.layer.cornerRadius = Self.round
    body.layer.borderWidth = Self.edge
    body.layer.shadowColor = CGColor(gray: 0, alpha: 1)
    body.layer.shadowOpacity = 0.27
    body.layer.shadowRadius = 12
    body.layer.shadowOffset = CGSize(width: 0, height: 8)
    list.layer.cornerRadius = Self.round - Self.edge
    light.layer.zPosition = -1
    light.isHidden = true
    list.addSubview(light)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  // Half a row, so the letters of the last one can still be read.
  override var fadeLength: CGFloat { (ink?.style.rowHeight ?? 0) / 2 }

  /// What the first rows want in points, without the edge.
  func width(_ ink: SuggestionInk, _ message: String?, _ head: [CompletionRow]) -> CGFloat {
    let inset = SuggestionRow.labelInset(ink)
    if let message { return inset + ink.smallWidth(message) + SuggestionRow.rowEnd }
    var widest: CGFloat = 0
    for row in head {
      let detail = row.detail.isEmpty ? 0 : SuggestionRow.detailGap + ink.smallWidth(row.detail)
      widest = max(widest, ink.labelWidth(row.label) + detail)
    }
    return inset + widest + SuggestionRow.rowEnd
  }

  /// Draws the rows in `box`, in points of the window without the edge.
  func show(_ frame: SuggestionFrame, _ look: SuggestionLook, name: String, box: CGRect) {
    guard let ink else { return }
    let row = ink.style.rowHeight
    let from = list.contentOffset.y
    let before = selected
    // A keyboard that comes up can cut the highlighted row away.
    let lower = !frame.opens && box.height < rowsHeight
    rowsHeight = box.height
    var to = from
    UIView.performWithoutAnimation {
      if look !== self.look {
        body.backgroundColor = UIColor(cgColor: look.colors.background)
        body.layer.borderColor = look.colors.border
        light.backgroundColor = UIColor(cgColor: look.colors.selected)
        // The system picks it by its own appearance and not by the theme.
        var white: CGFloat = 1
        body.backgroundColor?.getWhite(&white, alpha: nil)
        list.indicatorStyle = white < 0.5 ? .white : .black
      }
      take(frame, look, name: name)
      let resized = lay(box, row)
      let most = max(0, CGFloat(message == nil ? count : 1) * row - box.height)
      to = frame.fresh ? 0 : resized ? min(max(from, 0), most) : from
      if frame.follow || lower, frame.selected >= 0 {
        to = SuggestionLayout.scrollToRow(
          at: to, row: frame.selected, from: frame.fresh ? 0 : before, rows: frame.count, rowHeight: row,
          height: box.height)
      }
      if frame.fresh || to != from { list.setContentOffset(CGPoint(x: 0, y: to), animated: false) }
      list.layoutIfNeeded()
      shadeEdges()
    }
    moveLight(frame, scrolled: to != from, width: box.width, row)
  }

  // True for another size. A list that only moves is not laid out.
  private func lay(_ box: CGRect, _ row: CGFloat) -> Bool {
    let outer = box.insetBy(dx: -Self.edge, dy: -Self.edge)
    let resized = bounds.size != outer.size
    bounds = CGRect(origin: .zero, size: outer.size)
    center = CGPoint(x: outer.midX, y: outer.midY)
    let item = CGSize(width: box.width, height: row)
    if layout.itemSize != item { layout.itemSize = item }
    if !resized { return false }
    // The body can be on its way in, so its frame says nothing.
    body.bounds = bounds
    body.center = CGPoint(x: bounds.midX, y: bounds.midY)
    // A row and its edge are always higher than two corners.
    body.layer.shadowPath = CGPath(
      roundedRect: bounds, cornerWidth: Self.round, cornerHeight: Self.round, transform: nil)
    shade.frame = bounds.insetBy(dx: Self.edge, dy: Self.edge)
    list.frame = shade.bounds
    return true
  }

  // The highlight glides to a row next to it. It jumps to one that is not, and where all rows moved.
  private func moveLight(_ frame: SuggestionFrame, scrolled: Bool, width: CGFloat, _ row: CGFloat) {
    let from = lit
    lit = selected
    light.isHidden = lit < 0
    let target = CGRect(x: 0, y: CGFloat(max(lit, 0)) * row, width: width, height: row)
    if light.frame == target { return }
    let glides = lit >= 0 && !frame.fresh && !scrolled && light.frame.size == target.size
      && SuggestionLayout.glides(from: from, to: lit, count: frame.count) && !UIAccessibility.isReduceMotionEnabled
    if glides {
      Self.animate(Self.glideMillis, { [light] in light.frame = target })
    } else {
      light.layer.removeAllAnimations()
      UIView.performWithoutAnimation { light.frame = target }
    }
  }

  /// The word is at `point` of the popup, which grows from there.
  func grow(from point: CGPoint) {
    word = CGPoint(x: point.x - bounds.midX, y: point.y - bounds.midY)
  }

  override var leaveMillis: Int { Self.closeMillis }

  override func moveIn(fromHere: Bool) {
    if !fromHere {
      UIView.performWithoutAnimation {
        let rest = 1 - Self.small
        body.alpha = 0
        body.transform = CGAffineTransform(
          a: Self.small, b: 0, c: 0, d: Self.small, tx: word.x * rest, ty: word.y * rest)
      }
    }
    Self.animate(Self.openMillis, { [body] in
      body.alpha = 1
      body.transform = .identity
    })
  }

  override func moveOut(_ end: @escaping @MainActor () -> Void) {
    Self.animate(Self.closeMillis, { [body] in body.alpha = 0 }, done: end)
  }

  override func hide() {
    body.layer.removeAllAnimations()
    body.alpha = 0
  }

  override func rest() {
    body.layer.removeAllAnimations()
    light.layer.removeAllAnimations()
    body.alpha = 1
    body.transform = .identity
  }
}

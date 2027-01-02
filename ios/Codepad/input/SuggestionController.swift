/// The colors and the texts of the list.
final class SuggestionLook {
  let colors: PopupColors
  let labels: CompletionLabels

  init(colors: PopupColors, labels: CompletionLabels) {
    self.colors = colors
    self.labels = labels
  }
}

/// What the popup or the strip draws in one frame.
struct SuggestionFrame {
  let strip: Bool
  let count: Int
  /// -1 without a highlight.
  let selected: Int
  /// The text of the only row a list opened by hand has while there is nothing to take, nil with items.
  let message: String?
  /// Another list than in the last frame, or another font, so it takes its sizes and its side anew.
  let opens: Bool
  /// It was not on the screen, so it comes with its motion.
  let enters: Bool
  /// Something in the list is not as in the last frame.
  let changed: Bool
  /// Nothing but the highlight.
  let onlyHighlight: Bool
  /// The items are others, so the list goes back to its start.
  let fresh: Bool
  /// The highlight moved by other means than the mouse, so its row has to be in view.
  let follow: Bool
}

/// Where the list is drawn.
@MainActor
protocol SuggestionScreen: AnyObject {
  /// Another object when a color or a text changed, nil without a theme for the list.
  var look: SuggestionLook? { get }

  /// Whether a strip has its place: always for an app that asked for one, else on a docked keyboard.
  var stripStands: Bool { get }

  /// The chip of a snippet stands in the strip's place while no list is open.
  var chipWaits: Bool { get }

  /// Whether the caret's row shows, through everything around the editor that scrolls.
  func wordInView() -> Bool

  /// Draws the list. False when no row fits.
  func show(_ frame: SuggestionFrame) -> Bool

  /// The strip stays after its word. Items that it did not read by then can not be read any more.
  func stays()

  /// Moves the list off the screen, then calls `done`.
  func close(_ done: @escaping () -> Void)

  /// Takes the list off the screen at once.
  func vanish()

  /// For a screen reader.
  func say(_ text: String)

  func schedule(after millis: Int, _ task: @escaping @MainActor () -> Void) -> any CompletionTask

  /// Asks for a frame, which calls `draw`.
  func wake()
}

/// Says when the list the editor draws shows and with what, and what a screen reader hears.
@MainActor
final class SuggestionController {
  /// Only an `open` list gives something to a tap. Until it is `gone` it takes every touch, so none reaches the text.
  enum Phase {
    case gone, open
    /// A strip between two words.
    case staying
    case closing
  }

  /// How long a list opened by hand waits for an answer before it says that it loads.
  static let loadingMillis = 300

  /// How long a strip stays after the last match, so that it does not blink between two words.
  static let stayMillis = 600

  /// Longer than a banner or a glance at Control Center takes the app's attention.
  static let pauseMillis = 500

  private(set) var phase = Phase.gone

  private let list: CompletionController
  private unowned let screen: any SuggestionScreen

  // The list as last drawn.
  private var strip = false
  private var look: SuggestionLook?
  private var version = -1
  private var start = 0
  private var count = 0
  private var selected = -1
  private var head: [CompletionRow] = []
  private var counted = false
  private var said = ""

  // The last list that opened, and whether its answer takes long.
  private var opening: CompletionController.Opening?
  private var slow = false

  // What moved the highlight since the last frame.
  private var movedByKey = false
  private var movedByMouse = false

  // The open list still has the sizes of the font before.
  private var resized = false

  private var loading: (any CompletionTask)?
  private var stay: (any CompletionTask)?
  private var pause: (any CompletionTask)?

  init(list: CompletionController, screen: any SuggestionScreen) {
    self.list = list
    self.screen = screen
  }

  /// A key moves the highlight, so its row is said.
  func keyMoves() {
    movedByKey = true
  }

  /// The editor has another font, which an open list takes in the next frame.
  func fontChanged() {
    if phase == .open { resized = true } else if phase == .staying { close() }
  }

  /// A mouse is over the row at `index`.
  func hover(_ index: Int) {
    if phase != .open || index == selected { return }
    movedByMouse = true
    list.highlight(index)
  }

  /// The app does not get the keys any more, maybe only for a moment.
  func appPauses() {
    pause?.cancel()
    pause = screen.schedule(after: Self.pauseMillis) { [weak self] in
      self?.pause = nil
      self?.list.hide()
    }
  }

  func appReturns() {
    pause?.cancel()
    pause = nil
  }

  /// At the end of each frame of the editor, while the list is open or on the screen.
  func draw() {
    let state = list.current
    if state.open && state.strip && !screen.stripStands { list.hide() }
    if list.open && update(list.current) { return }
    if phase == .open { return leave() }
    if phase != .staying { return }
    if screen.chipWaits { vanish() } else if list.dismissed || !screen.stripStands { close() }
  }

  /// The editor leaves the window, or draws no list any more.
  func stop() {
    loading?.cancel()
    loading = nil
    appReturns()
    vanish()
  }

  // Draws the open list. False when it has nothing to show.
  private func update(_ state: CompletionState) -> Bool {
    if opening !== list.opening { opened(state) }
    let look = screen.look
    let message = look.flatMap { self.message(state, $0.labels) }
    if state.count == 0 && message == nil { return false }
    // A key must not take a row that nobody sees.
    guard let look, screen.wordInView() else {
      list.hide()
      return false
    }
    let changed = state.version != version || look !== self.look
    let head = changed ? list.head() : self.head
    let ids = head.map(\.id)
    let before = self.head.map(\.id)
    // An edit in front of the word moves it, another word brings other items. A strip and a popup have other sizes.
    let other = state.strip != strip || (state.start != start && Set(ids).isDisjoint(with: before))
    let opens = phase != .open || other || resized
    let longer = state.count >= count && ids.starts(with: before)
    let highlighted = state.selected != selected
    let frame = SuggestionFrame(
      strip: state.strip, count: state.count, selected: state.selected, message: message, opens: opens,
      enters: phase != .open && phase != .staying, changed: changed || opens,
      onlyHighlight: highlighted && !opens && look === self.look && state.count == count && head == self.head,
      fresh: opens || !longer, follow: opens || !longer || (highlighted && !movedByMouse))
    if !screen.show(frame) {
      list.hide()
      return false
    }
    if opens {
      phase = .open
      resized = false
      stay?.cancel()
      stay = nil
      counted = false
      said = ""
    }
    speak(state, message, look.labels)
    strip = state.strip
    self.look = look
    version = state.version
    start = state.start
    count = state.count
    selected = state.selected
    self.head = head
    movedByKey = false
    movedByMouse = false
    return true
  }

  private func opened(_ state: CompletionState) {
    opening = list.opening
    slow = false
    loading?.cancel()
    loading = nil
    if !state.byHand || state.count > 0 { return }
    loading = screen.schedule(after: Self.loadingMillis) { [weak self] in
      guard let self else { return }
      loading = nil
      slow = true
      screen.wake()
    }
  }

  // What a list opened by hand says while it has no items. A letter typed since asked for nothing.
  private func message(_ state: CompletionState, _ labels: CompletionLabels) -> String? {
    let opening = list.opening
    if state.count > 0 || !state.byHand || state.start != opening.start || state.end != opening.end { return nil }
    let text = !state.loading ? labels.empty : slow ? labels.loading : ""
    return text.isEmpty ? nil : text
  }

  private func speak(_ state: CompletionState, _ message: String?, _ labels: CompletionLabels) {
    if let message {
      say(message)
    } else if !counted {
      counted = true
      say(labels.count(state.count))
    } else if movedByKey && state.selected != selected, let row = list.row(at: state.selected) {
      say(SuggestionText.name(row, labels))
    }
  }

  private func say(_ text: String) {
    if text == said { return }
    said = text
    if !text.isEmpty { screen.say(text) }
  }

  // The list closed in the core. A strip stays a moment, unless the person sent it away or something takes its place.
  private func leave() {
    look = nil
    version = -1
    selected = -1
    head = []
    movedByKey = false
    movedByMouse = false
    if strip && screen.chipWaits {
      vanish()
    } else if strip && !list.dismissed && screen.stripStands && !resized {
      phase = .staying
      screen.stays()
      stay = screen.schedule(after: Self.stayMillis) { [weak self] in self?.close() }
    } else {
      close()
    }
  }

  private func close() {
    stay?.cancel()
    stay = nil
    phase = .closing
    screen.close { [weak self] in
      if let self, phase == .closing { vanish() }
    }
  }

  private func vanish() {
    stay?.cancel()
    stay = nil
    phase = .gone
    screen.vanish()
  }
}

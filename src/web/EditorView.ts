/// <reference lib="dom" />
import { completionOptions, type PackedAnswer } from '../completions';
import type {
  NativeCompletionOptions,
  NativeCompletionRequest,
  NativeCompletions,
  NativePopupColors,
} from '../specs/CodeEditorView.nitro';
import { githubLight } from '../themes/githubLight';
import type {
  CaretDirection,
  ContentInsets,
  Decoration,
  Rect,
  SearchHit,
  SearchQuery,
  SnippetEvent,
  Suggestions,
  Theme,
} from '../types';
import { CompletionController } from './CompletionController';
import { chunksOf } from './chunks';
import { clippedBy, drawnScale } from './clip';
import { EditorCore, type MoveUnit, type WebChange } from './core/EditorCore';
import { Layout } from './core/Layout';
import type { CoreModule } from './core/module';
import type { SnippetStop } from './core/Snippets';
import {
  measureBaseline,
  measureTextBox,
  type UnderlineLink,
  underlineLayer,
  underlinePieces,
} from './decorations';
import { div, put } from './dom';
import { EditMenu } from './EditMenu';
import { type DecodedFrame, decodeFrame } from './frame';
import { HANDLE_HEIGHT, type HandleEnds, Handles } from './Handles';
import { CaretMover, type LineGeometry } from './input/CaretMover';
import type { HandleKind } from './input/GestureMachine';
import { InputHost } from './input/InputHost';
import { keyboardTopIn, overlapOf, visibleBottomIn, watchViewport } from './input/keyboardInset';
import { completionKey, keyCommand, snippetKey } from './input/keys';
import { type Box, PointerHost } from './input/PointerHost';
import { lineUnit } from './input/units';
import { WebInputSession } from './input/WebInputSession';
import { ensureInjected, ensureLanguage, onRegistered } from './loader';
import { probeKey, probing, registerView, requestPump } from './pump';
import { SnippetController } from './SnippetController';
import type { WordBox } from './SuggestionPopup';
import { SuggestionsView } from './SuggestionsView';
import { firstEndingAfter, SearchController } from './search';
import { stopBoxes, stopColors } from './stops';
import { forgetWidths } from './suggestionStyle';
import { type CssTheme, type CssTokenStyle, cssTheme } from './theme';

export type ViewOptions = {
  theme: Theme;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  lineNumbers: boolean;
  softWrap: boolean;
  highlightActiveLine: boolean;
  matchBrackets: boolean;
  textPadding: number;
  contentInsets: ContentInsets;
  scrollEnabled: boolean;
  placeholder: string;
  readOnly: boolean;
  tabSize: number;
  insertSpaces: boolean;
  autoIndent: boolean;
  autoCloseBrackets: boolean;
  onContentSize?: (width: number, height: number) => void;
  onScroll?: (x: number, y: number, contentWidth: number, contentHeight: number) => void;
  onFirstDraw?: () => void;
  onChange?: (change: WebChange) => void;
  // Once after the changes of each edit, for a listener of the whole text.
  onText?: () => void;
  onSelection?: (anchor: number, head: number, revision: number) => void;
  suggestions: Suggestions;
  autoFocus: boolean;
  avoidKeyboard: boolean;
  keyboardOffset: number;
  /** Receives the element that holds the keyboard focus. */
  onFocus?: (input: HTMLElement) => void;
  onBlur?: () => void;
  onGapLayout?: (gaps: GapRect[]) => void;
  completions: NativeCompletionOptions;
  /** The colors of the suggestion list, only with completions. */
  popup?: NativePopupColors;
  onCompletionRequest?: (request: NativeCompletionRequest) => void;
  onCompletions?: (list: NativeCompletions) => void;
  onSnippet?: (snippet: SnippetEvent | null) => void;
};

export type GapRect = { line: number; rect: Rect };

// The defaults of website/docs/reference/props.md.
export const DEFAULT_OPTIONS: ViewOptions = {
  theme: githubLight,
  fontFamily: '',
  fontSize: 14,
  lineHeight: 1.4,
  lineNumbers: true,
  softWrap: false,
  highlightActiveLine: true,
  matchBrackets: true,
  textPadding: 8,
  contentInsets: {},
  scrollEnabled: true,
  placeholder: '',
  readOnly: false,
  tabSize: 4,
  insertSpaces: true,
  autoIndent: true,
  autoCloseBrackets: true,
  suggestions: 'off',
  autoFocus: false,
  avoidKeyboard: false,
  keyboardOffset: 0,
  completions: completionOptions(undefined, false),
};

const MONOSPACE = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';
const SNAPSHOT_INFO_INTS = 7;
const CARET_WIDTH = 2;
// How long an animated scrollToLine runs, as ScrollController.kt.
const LINE_SCROLL_MS = 250;
const INT32_MAX = 2147483647;
// The keyboard top the core reads as no keyboard.
const NO_KEYBOARD = INT32_MAX;
// The most edits of one batch whose lines keep their colors. A replace all can bring thousands.
const MAX_KEPT = 256;
// More units than a line can have.
const REST_OF_LINE = 2 ** 30;
// How long the insertion handle shows after a tap, as Android.
const INSERTION_HANDLE_MS = 4000;

// A page scroller, its band as laid out, the lowest window y the caret's row may use, the scroll above it and its own.
type PageRoom = {
  scroller: HTMLElement | null;
  top: number;
  bottom: number;
  limit: number;
  above: number;
  offset: number;
};

// The browser clipboard, which only a secure origin has.
function browserClipboard(): Clipboard {
  const c = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
  if (!c)
    throw new Error(
      '[codepad] the clipboard needs a secure origin: https, or localhost while developing',
    );
  return c;
}
const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform);
// A run of Hebrew or Arabic script anywhere in a row.
const RTL_TEXT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
// Rows of '0' widths the visible span reaches past the rows its probes find, enough for a row of Arial's narrowest letters.
const SPAN_ROWS = 3;
const MOVES: Partial<Record<CaretDirection, [MoveUnit, boolean]>> = {
  left: ['char', false],
  right: ['char', true],
  wordLeft: ['word', false],
  wordRight: ['word', true],
  lineStart: ['lineStart', false],
  lineEnd: ['lineEnd', true],
  documentStart: ['docStart', false],
  documentEnd: ['docEnd', true],
};

type Entry = {
  el: HTMLDivElement;
  revision: number;
  spans: Int32Array | null;
  text: string;
  // Edited since its last draw: the element is reused, but the frame reads the line again.
  stale?: boolean;
  // The underlines painted into it, as described by underlinesByLine.
  underlines: string;
};

// One layer's marks on a line, in a box placed where the line is, kept while the line and its marks stay the same.
type LineMarks = { line: number; desc: string; box: HTMLElement };

// One run of a painted line: key is empty for bare text, else the span's resolved style.
type PaintRun = { key: string; text: string; style: CssTokenStyle | null };
// A painted run with the underline spans it sits in, keyed by their ids and looks.
type PaintPiece = PaintRun & { chain?: UnderlineLink<LineUnderline>[]; mark?: string };
type PaintedRun = { key: string; mark: string; parts: Text[] };

// An underline's part on one line, as columns of that line.
type LineUnderline = { d: Extract<Decoration, { kind: 'underline' }>; a: number; b: number };

// The underlines on each drawn line, with a description that changes when what a line paints does.
type LineUnderlines = {
  key: string;
  lines: Map<number, LineUnderline[]>;
  descs: Map<number, string>;
};

// The spans the edited lines had, moved along with each edit, kept until a parse lands.
type Kept = { revision: number; spans: Map<number, Int32Array> };

// Takes the offsets it comes with through at, since the end of a composed word can move the text before it runs.
type Edit = (at: (offset: number) => number) => void;
// The changes of one edit to tell, and how many of them went out. after: what is told once all of them are.
type Batch = { events: (() => void)[]; sent: number; after: (() => void)[] };

// One editor drawn as DOM lines from the core, outside React's render. The web twin of CodeEditorView.swift.
export class EditorView {
  readonly core: EditorCore;
  readonly layout: Layout;
  private readonly m: CoreModule;
  private o: ViewOptions = DEFAULT_OPTIONS;
  private css: CssTheme = cssTheme(githubLight);
  private readonly root: HTMLDivElement;
  private readonly scroller: HTMLDivElement;
  private readonly content: HTMLDivElement;
  private readonly gutter: HTMLDivElement;
  private readonly textLayer: HTMLDivElement;
  private readonly activeLine: HTMLDivElement;
  private readonly placeholderEl: HTMLDivElement;
  private readonly unregister: () => void;
  private readonly resize: ResizeObserver | null;
  private readonly cache = new Map<number, Entry>();
  private readonly attached = new Set<number>();
  private readonly gutterLines = new Map<number, HTMLDivElement>();
  private kept: Kept | null = null;
  private language = '';
  private languageReady = false;
  private appliedRevision = -1;
  private drawnSnapshot = 0;
  private seenSnapshots = 0;
  private dirty = true;
  private destroyed = false;
  // The next frame parses before it draws: the lines on screen lost colors an edit could not keep, or none came yet.
  urgent = false;
  private drawn = false;
  private rowHeight = 0;
  private charWidth = 0;
  private lastContent = { width: -1, height: -1 };
  private lastScroll = { x: 0, y: 0 };
  private lastSelection = { anchor: 0, head: 0 };
  private frameInts = 0;
  private frameIntsCap = 0;
  private frameText = 0;
  private frameTextCap = 0;
  // The editor's own scroll hides the insertion handle, as Android's onScrolled. The page's scroll and the keyboard only redraw.
  private readonly onScrollEvent = () => {
    if (!this.handleDrag) this.hideInsertion();
    this.invalidate();
  };
  private readonly onPageEvent = () => this.invalidate();
  // The window or the page scroller changed size, or something scrolled: a page-mode editor checks its caret's room.
  private readonly onPageChange = () => {
    this.pageCheck = true;
    this.invalidate();
  };
  private readonly completions: CompletionController;
  // The placeholders of the last accepted suggestion, while the user fills them in.
  private readonly snippet: SnippetController;
  // The list the editor draws itself, null without one.
  private suggestionsView: SuggestionsView | null = null;
  // What the strip has of the bottom since the last press ended.
  private roomKept = 0;
  private listListens = false;
  // A press outside takes the focus before its click comes, so the list an app draws stays open until the press ends.
  private pressed = false;
  // Whether that press ended in a call on the editor, such as an accept or a letter from the app's own keys.
  private pressUsed = false;
  private readonly onPagePress = () => {
    this.pressed = true;
    this.pressUsed = false;
  };
  private readonly onPageRelease = () => {
    // The click follows in the same task.
    setTimeout(() => {
      this.pressed = false;
      if (!this.pressUsed) this.focusLeft();
    }, 0);
  };
  // The key the list or a snippet took, until it comes up.
  private takenKey: string | null = null;
  private readonly onKeyUp = (e: Event) => {
    this.completions.keyUp();
    // The dialog of react-native-web closes when Escape comes up.
    if ((e as KeyboardEvent).key !== this.takenKey) return;
    e.stopPropagation();
    this.takenKey = null;
  };
  // An edit whose listeners still run, which can edit again.
  private applying = false;
  // The events of that edit, with those of the edits its listeners made since, and how many of them went out.
  private batch: Batch = { events: [], sent: 0, after: [] };
  // The revision of the last text an app was told of.
  private toldText = -1;
  // The scroll at the last frame, and whether something around the editor scrolled since.
  private listScroll = { x: 0, y: 0 };
  private listMoved = false;
  // Whether the word of the open list was in view since it opened. A smooth scroll can still be on its way there.
  private listSeen = false;
  private listWatched = false;
  private readonly onListScroll = () => {
    this.listMoved = true;
    requestPump();
  };
  // A pointer drag writes the textarea once at its end, or before the next key when one comes first.
  private pointerSelecting = false;
  private textareaStale = false;
  private offViewport: () => void = () => {};
  // The keyboard's overlap with the editor, part of the bottom inset under avoidKeyboard.
  private keyboard = 0;
  // The lowest textarea top in view coordinates that the keyboard leaves visible, and whether placeInput holds to it.
  private inputLimit = 0;
  private clampInput = false;
  // Page mode under avoidKeyboard: last keyboard top, reveal or room check due, last room, short reveal, scroller.
  private pageKeyboard = NO_KEYBOARD;
  private pageReveal = false;
  private pageCheck = false;
  private pageRoomSeen: PageRoom | null = null;
  private pageShort = false;
  private pageLeftY = 0;
  // The scroller the last page reveal moved and the scroll above it then, undefined before any reveal.
  private pageLeftHost: HTMLElement | null | undefined;
  private pageLeftAbove = 0;
  private pageWatched: Element | null = null;
  // The textarea lost the focus with its window and keeps it as the active element.
  private windowAway = false;
  private readonly pageResize: ResizeObserver | null;
  // Injection names the engine found no language for, and the ids this view already refreshed after.
  private readonly missed = new Set<string>();
  private readonly refreshedFor = new Set<string>();
  private readonly offRegistered = onRegistered(() => {
    if (this.missed.size) this.loadMissed();
  });
  readonly session: WebInputSession;
  private readonly input: InputHost;
  // The app's line backgrounds over the active line. Underlines are painted with the text.
  private readonly lineBackgroundLayer = div(
    'position:absolute;left:0;top:0;width:100%;pointer-events:none;',
  );
  // Search matches under the selection, the selected match in the active color.
  private readonly matchLayer = div('position:absolute;left:0;top:0;pointer-events:none;');
  private readonly bracketLayer = div('position:absolute;left:0;top:0;pointer-events:none;');
  // The bracket pair for a revision, caret and snapshot, so a scroll does not look it up again.
  private bracketPair: { key: string; pair: number[] | null } = { key: '', pair: null };
  private readonly bracketMarks = new Map<Entry, LineMarks>();
  // The boxes of the placeholders, under everything but the line backgrounds. Made with the first ones.
  private stopLayer: HTMLDivElement | null = null;
  private readonly stopMarks = new Map<Entry, LineMarks>();
  // An animated scrollToLine: the scroll it started from, when, and the line it ends on.
  private lineScroll: { line: number; from: number; start: number } | null = null;
  private readonly stopLineScrollEvent = () => {
    this.lineScroll = null;
  };
  private readonly matchMarks = new Map<Entry, LineMarks>();
  private readonly search: SearchController;
  private underlines: LineUnderlines = { key: '', lines: new Map(), descs: new Map() };
  private readonly backgroundEls: HTMLElement[] = [];
  // Bumped when the theme, the font or the text's place changes, so every overlay is planned again.
  private overlayVersion = 0;
  private placedAt = '';
  // The view size configure() last read, and the content size the last frame wrote.
  private viewWidth = 0;
  private viewHeight = 0;
  private contentWidth = 0;
  private contentHeight = 0;
  private scrollbarMayChange = false;
  // The last font measurement found the editor hidden, so the draw that shows it measures again.
  private unseen = false;
  private baseline = 0;
  // A text span's box in its row, where underline backgrounds are placed from.
  private textBox = { top: 0, bottom: 0 };
  private drawnWindow = { first: 0, last: -1 };
  // The scroller's position as the draw last read or wrote it.
  private readonly shownScroll = { x: 0, y: 0 };
  // Each line element's runs as last painted.
  private readonly painted = new WeakMap<HTMLDivElement, PaintedRun[]>();
  private drawnGaps: GapRect[] = [];
  private reportedGaps = '[]';
  private readonly selectionLayer = div('position:absolute;left:0;top:0;pointer-events:none;');
  private readonly composingLayer = div(
    'position:absolute;left:0;top:0;z-index:1;pointer-events:none;',
  );
  private readonly caretEl = div(
    `position:absolute;width:${CARET_WIDTH}px;z-index:1;pointer-events:none;display:none;animation:codepad-blink 1s steps(1) infinite;`,
  );
  private inputting = false;
  private readonly mover = new CaretMover();
  private movingVertically = false;
  // The caret scrolls into view on the next draw, before the page paints.
  private revealing = false;
  // The caret as the last frame measured it, null while its line is not drawn.
  private drawnCaret: Rect | null = null;
  // The row of the drawn caret inside its wrapped line.
  private drawnCaretRow = 0;
  // Hidden copies of lines a caret move measured, dropped on the next draw.
  private readonly measuring = new Map<number, { el: HTMLDivElement; text: string }>();
  private readonly geometry: LineGeometry = {
    rows: (line) => Math.max(1, Math.round(this.lineEl(line).offsetHeight / this.rowHeight)),
    rowOf: (line, column) =>
      Math.min(this.pointIn(this.lineEl(line), column).row, this.geometry.rows(line) - 1),
    caretX: (line, column) => this.pointIn(this.lineEl(line), column).x,
    columnAt: (line, row, x) => this.columnAt(line, row, x),
  };
  private readonly pointer: PointerHost;
  private readonly handles: Handles;
  private readonly menu: EditMenu;
  // Where a right click opened the menu, which then stays at the pointer.
  private menuAt: { x: number; y: number } | null = null;
  // True while the last pointer down on the editor was touch or pen: only then do handles show.
  private touchMode = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  private insertionShown = false;
  private insertionTimer: ReturnType<typeof setTimeout> | undefined;
  // A handle drag: the finger's offset below the handle's top, and the selection end that stays.
  private handleDrag: { dy: number; fixed: number } | null = null;
  // The selection is a placeholder that the editor chose, which shows no handles until a finger touches the text.
  private choseStop = false;
  // A press on the text or the line numbers keeps the focus, so a click in a focused editor never blurs it.
  private readonly onMouseDownEvent = (e: MouseEvent) => {
    const target = e.target as Node;
    const s = this.scroller;
    const r = s.getBoundingClientRect();
    // The scroller's own area past short content, never its scrollbars.
    const beside =
      target === s && e.clientX < r.left + s.clientWidth && e.clientY < r.top + s.clientHeight;
    const inside = this.textLayer.contains(target) || this.gutter.contains(target) || beside;
    if ((e.button !== 0 && e.button !== 2) || !inside) return;
    e.preventDefault();
    this.pointer.press(e);
  };

  constructor(host: HTMLElement, m: CoreModule, text = '') {
    this.m = m;
    this.core = new EditorCore(m, text);
    this.search = new SearchController(this.core, () => this.invalidate());
    this.layout = new Layout(this.core);
    this.root = div(
      'display:flex;flex-direction:column;position:relative;overflow:hidden;width:100%;height:100%;direction:ltr;',
    );
    this.scroller = div('position:absolute;inset:0;overflow:auto;');
    this.scroller.dataset.scroller = '';
    this.content = div('position:relative;');
    // Safari selects a line number and opens its own callout on a long press without these.
    this.gutter = div(
      'position:sticky;left:0;top:0;z-index:2;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;',
    );
    // Clipped sideways, so only a line too wide brings a scrollbar and never a placeholder or the caret at the edge.
    this.textLayer = div('position:absolute;left:0;top:0;width:100%;height:100%;overflow-x:clip;');
    this.activeLine = div('position:absolute;left:0;right:0;display:none;');
    this.placeholderEl = div('position:absolute;white-space:pre;display:none;pointer-events:none;');
    this.textLayer.append(
      this.activeLine,
      this.lineBackgroundLayer,
      this.matchLayer,
      this.bracketLayer,
      this.selectionLayer,
      this.placeholderEl,
      this.composingLayer,
      this.caretEl,
    );
    this.textLayer.style.userSelect = 'none';
    this.textLayer.style.webkitUserSelect = 'none';
    this.caretEl.dataset.caret = '';
    this.selectionLayer.dataset.selection = '';
    this.activeLine.dataset.activeLine = '';
    this.session = new WebInputSession(this.core, (edit) => this.applyInput(edit));
    this.completions = new CompletionController(this.core, {
      composing: () => {
        const range = this.session.composing;
        return range && this.core.text(range.start, range.end);
      },
      request: (request) => this.safely(() => this.o.onCompletionRequest?.(request)),
      changed: () => {
        const listener = this.o.onCompletions;
        return listener && ((list) => this.safely(() => listener(list)));
      },
      rectAt: (offset) => this.caretRect(offset),
      strip: () => this.suggestionsView?.opensStrip() ?? false,
      wake: requestPump,
    });
    this.snippet = new SnippetController(this.core, () => {
      const listener = this.o.onSnippet;
      return listener && ((snippet) => this.safely(() => listener(snippet)));
    });
    this.input = new InputHost(this.root, this.session, {
      keyDown: (e) => this.keyDown(e),
      clipboard: (cut) => this.clipboard(cut),
      focusChanged: (focused) => {
        // Chrome blurs the textarea during a long press, and the release focuses it again.
        if (!focused && !this.pointer.holdsTouch) this.hideMenu();
        // A window or tab switch blurs and focuses the textarea while it stays the active element: one focus session.
        if (focused) {
          if (!this.windowAway) this.pageReveal = true;
          this.windowAway = false;
        } else if (this.input.focused) {
          this.windowAway = true;
        } else {
          this.windowAway = false;
          this.pageShort = false;
          this.pageRoomSeen = null;
        }
        if (!focused && !this.pressed) this.focusLeft();
        this.safely(() => (focused ? this.o.onFocus?.(this.input.textarea) : this.o.onBlur?.()));
        this.invalidate();
      },
      changed: (typed) => {
        this.afterInput(typed);
        this.invalidate();
      },
      history: (undo) => {
        if (this.o.readOnly) return;
        this.perform(() => (undo ? this.core.undo() : this.core.redo()));
      },
    });
    this.pointer = new PointerHost(this.scroller, {
      offsetAt: (x, y, clamp) => this.offsetAt(x, y, clamp),
      selection: () => this.core.selection,
      select: (anchor, head) => this.pointerSelect(anchor, head),
      wordAt: (offset) => this.core.wordAt(offset),
      lineUnit: (offset) => lineUnit(this.core, offset),
      inGap: (y) => this.inGap(y),
      focus: () => this.focus(),
      stopLineScroll: () => {
        this.lineScroll = null;
      },
      visibleBox: () => this.visibleBox(),
      autoscroll: (dx, dy) => this.autoscroll(dx, dy),
      dragEnded: () => {
        if (!this.destroyed) this.syncTextarea();
      },
      pointerDown: (kind) => this.pointerDown(kind),
      waits: () => this.suggestionsView !== null,
      released: () => this.invalidate(),
      showInsertion: () => this.showInsertion(),
      handleAt: (x, y) => this.handleAt(x, y),
      moveHandle: (kind, x, y) => this.moveHandle(kind, x, y),
      endHandleDrag: () => {
        this.handleDrag = null;
        this.handles.dragging = false;
        if (this.insertionShown) this.fadeInsertionLater();
        this.showMenu();
      },
      showMenu: (at) => this.showMenu(at),
      hideMenu: () => this.hideMenu(),
    });
    this.menu = new EditMenu({
      canCut: () => !this.o.readOnly && this.hasSelection(),
      canCopy: () => this.hasSelection(),
      canPaste: () =>
        !this.o.readOnly &&
        typeof navigator !== 'undefined' &&
        typeof navigator.clipboard?.readText === 'function',
      cut: () => {
        if (!this.input.execute('cut')) this.clipboardFailed(this.cutSelection());
      },
      copy: () => {
        if (!this.input.execute('copy')) this.clipboardFailed(this.copySelection());
      },
      paste: () => this.clipboardFailed(this.pasteClipboard()),
      selectAll: () => this.apply(() => this.core.selectAll()),
    });
    this.handles = new Handles(this.textLayer);
    // The browser keeps panning and pinch zoom, the editor takes taps and long presses.
    this.scroller.style.touchAction = 'manipulation';
    this.textLayer.style.setProperty('-webkit-touch-callout', 'none');
    this.scroller.addEventListener('mousedown', this.onMouseDownEvent);
    blinkStyle();
    this.content.append(this.gutter, this.textLayer);
    this.scroller.append(this.content);
    this.root.append(this.scroller);
    host.append(this.root);
    this.scroller.addEventListener('scroll', this.onScrollEvent, { passive: true });
    // A wheel ends an animated scrollToLine, as a press does in the pointer host.
    this.scroller.addEventListener('wheel', this.stopLineScrollEvent, { passive: true });
    this.resize =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.invalidate());
    this.resize?.observe(this.scroller);
    this.pageResize =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(this.onPageChange);
    document.fonts?.ready.then(() => this.remeasure());
    document.fonts?.addEventListener?.('loadingdone', this.remeasureEvent);
    this.lastSelection = this.core.selection;
    this.applyOptions(true);
    this.unregister = registerView(this);
  }

  setOptions(next: Partial<ViewOptions>): void {
    if (this.destroyed) return;
    const before = this.o;
    this.o = { ...this.o, ...next };
    const sizes =
      before.fontFamily !== this.o.fontFamily ||
      before.fontSize !== this.o.fontSize ||
      before.tabSize !== this.o.tabSize ||
      before.softWrap !== this.o.softWrap;
    const metrics = sizes || before.lineHeight !== this.o.lineHeight;
    const looks =
      metrics ||
      before.theme !== this.o.theme ||
      before.lineNumbers !== this.o.lineNumbers ||
      before.scrollEnabled !== this.o.scrollEnabled;
    if (before.scrollEnabled !== this.o.scrollEnabled) this.listenToPage(!this.o.scrollEnabled);
    if (before.scrollEnabled !== this.o.scrollEnabled) this.pageReveal = true;
    if (before.keyboardOffset !== this.o.keyboardOffset) this.pageCheck = true;
    if (
      before.avoidKeyboard !== this.o.avoidKeyboard ||
      before.scrollEnabled !== this.o.scrollEnabled
    ) {
      // A short reveal belongs to the page mode it started in.
      this.pageShort = false;
      this.pageRoomSeen = null;
    }
    if (before.avoidKeyboard !== this.o.avoidKeyboard) {
      this.offViewport();
      this.offViewport = this.o.avoidKeyboard ? watchViewport(this.onPageEvent) : () => {};
    }
    this.input.setSuggestions(this.o.suggestions);
    this.input.setReadOnly(this.o.readOnly);
    if (
      before.tabSize !== this.o.tabSize ||
      before.insertSpaces !== this.o.insertSpaces ||
      before.autoIndent !== this.o.autoIndent ||
      before.autoCloseBrackets !== this.o.autoCloseBrackets
    ) {
      this.core.settings = {
        tabSize: this.o.tabSize,
        insertSpaces: this.o.insertSpaces,
        autoIndent: this.o.autoIndent,
        autoCloseBrackets: this.o.autoCloseBrackets,
      };
    }
    if (before.completions !== this.o.completions || before.readOnly !== this.o.readOnly) {
      const enabled = this.o.completions.enabled && !this.o.readOnly;
      if (!enabled) this.endSnippet();
      this.drawList(enabled && this.o.completions.display !== 'none');
      this.completions.configure({ ...this.o.completions, enabled });
      this.listenForList(enabled);
      // The room of a strip can come.
      if (this.suggestionsView) this.pageCheck = true;
    }
    if (looks) this.applyOptions(metrics);
    // A line height alone changes no width and no wrapped row. Bold or italic tokens can, in a font that is not monospace.
    if (sizes) this.relayout();
    else if (metrics || before.theme !== this.o.theme) this.dropLines();
    this.invalidate();
  }

  // Draws plain text until the language and the languages it injects have loaded, then colors.
  setLanguage(id: string): void {
    if (this.destroyed) return;
    if (id === this.language) return;
    this.language = id;
    this.languageReady = false;
    this.kept = null;
    this.missed.clear();
    this.refreshedFor.clear();
    this.core.setLanguage('');
    this.completions.afterInput(false);
    this.invalidate();
    if (!id) return;
    ensureLanguage(this.m, id).then((ok) => {
      if (this.destroyed || this.language !== id || !ok) return;
      this.languageReady = this.core.setLanguage(id);
      this.urgent = this.languageReady;
      this.completions.afterInput(false);
      this.invalidate();
    });
  }

  // Runs an edit, then hands its changes and selection to the cache and the listeners. typed: as from a keyboard.
  apply(edit: Edit, typed = false): void {
    if (this.destroyed) return;
    const nested = this.applying;
    this.applying = true;
    try {
      this.applyNow(edit);
    } finally {
      this.applying = nested;
    }
    // Once per batch: the edit of a listener belongs to the one around it, and the keyboard's own reports back itself.
    if (!nested && !this.inputting) this.afterInput(typed, true);
  }

  // Once after each batch of edits and caret moves, as CompletionController.afterInput.
  private afterInput(typed: boolean, byApp = false): void {
    this.completions.afterInput(typed, byApp);
    this.snippet.sync();
  }

  private applyNow(edit: Edit): void {
    const outside = !this.inputting;
    let first: WebChange[] = [];
    // An edit from outside the keyboard ends a composition first, so it undoes on its own.
    if (outside && this.session.holds) {
      this.session.external();
      // The copies of a linked placeholder in front of it, which wait for that end.
      first = this.core.takeChanges();
    }
    edit((offset) => first.reduce(movedBy, offset));
    const changes = [...first, ...this.core.takeChanges()];
    if (changes.length) {
      this.hideInsertion();
      this.hideMenu();
    }
    for (const change of changes) this.search.onChange(change);
    this.changed(changes);
    if (changes.length && this.pointer.dragging)
      this.pointer.follow((offset) => changes.reduce(movedBy, offset));
    const s = this.core.selection;
    // The insertion handle belongs to a caret, so a range ends it.
    if (s.anchor !== s.head) this.hideInsertion();
    const moved = s.anchor !== this.lastSelection.anchor || s.head !== this.lastSelection.head;
    if (moved) this.lastSelection = s;
    if (moved && changes.length === 0) this.choseStop = false;
    if (moved && !this.movingVertically) this.mover.reset();
    if (outside && this.pointerSelecting) this.textareaStale = true;
    else if (outside) this.syncTextarea();
    this.invalidate();
    const { revision } = this.core;
    const events = changes.map((change) => () => this.o.onChange?.(change));
    const after: (() => void)[] = [];
    if (changes.length) after.push(() => this.tellText());
    if (moved) after.push(() => this.o.onSelection?.(s.anchor, s.head, revision));
    // A listener made this edit. What is left of the one it heard of comes first, its text and its selection too.
    const outer = this.batch;
    const before = outer.after.splice(0);
    if (outer.sent < outer.events.length) {
      for (const list of [before, events, after])
        for (const event of list) outer.events.push(event);
      return;
    }
    events.unshift(...before);
    const batch: Batch = { events, sent: 0, after };
    this.batch = batch;
    // Listeners run last, so one that throws leaves the editor and the textarea in step.
    while (batch.sent < events.length) this.safely(events[batch.sent++] as () => void);
    while (after.length) this.safely(after.shift() as () => void);
    // Or the texts of the changes would stay in memory until the next edit.
    this.batch = { events: [], sent: 0, after: [] };
  }

  // Not again when a listener's edit was in the last one already.
  private tellText(): void {
    if (this.toldText === this.core.revision) return;
    this.toldText = this.core.revision;
    this.o.onText?.();
  }

  focus(): void {
    if (this.destroyed) return;
    this.input.focus();
  }

  blur(): void {
    if (this.destroyed) return;
    this.input.blur();
  }

  get focused(): boolean {
    return !this.destroyed && this.input.focused;
  }

  // The document offset under a page point, or null outside the drawn text. With clamp, a point outside the visible box maps to its edge.
  offsetAt(clientX: number, clientY: number, clamp = false): number | null {
    if (this.destroyed) return null;
    let x = clientX;
    let y = clientY;
    if (clamp) {
      const box = this.visibleBox();
      x = Math.min(Math.max(x, box.left), box.right - 1);
      y = Math.min(Math.max(y, box.top), box.bottom - 1);
    }
    return this.textOffsetAt(x, y) ?? this.offsetBeside(x, y, clamp);
  }

  // The part of the editor the page shows, right of the line numbers and inside the scrollbars.
  private visibleBox(): Box {
    const r = this.scroller.getBoundingClientRect();
    const left = this.o.lineNumbers ? this.gutter.getBoundingClientRect().right : r.left;
    const page = document.documentElement;
    let top = Math.max(r.top, 0);
    let bottom = Math.min(r.top + this.scroller.clientHeight, page.clientHeight);
    const host = this.o.scrollEnabled ? null : this.pageScroller();
    if (host) {
      const h = host.getBoundingClientRect().top + host.clientTop;
      top = Math.max(top, h);
      bottom = Math.min(bottom, h + host.clientHeight);
    }
    return {
      left: Math.max(left, 0),
      top,
      right: Math.min(r.left + this.scroller.clientWidth, page.clientWidth),
      bottom,
    };
  }

  // One autoscroll step of a held drag: the editor's own scroll, or the page's with scrolling off. True when it moved.
  private autoscroll(dx: number, dy: number): boolean {
    const s = this.scroller;
    const x = s.scrollLeft;
    const y = this.scrollNow();
    if (dx && !this.o.softWrap) s.scrollLeft = x + dx;
    if (dy) this.scrollTo(y + dy);
    const moved = s.scrollLeft !== x || this.scrollNow() !== y;
    if (moved) this.invalidate();
    return moved;
  }

  // A selection from a mouse drag or a held touch, which skips the textarea write until the gesture ends.
  private pointerSelect(anchor: number, head: number): void {
    this.pointerSelecting = this.pointer.dragging;
    const { holds } = this.session;
    try {
      this.apply((at) => this.core.setSelection(at(anchor), at(head)));
    } finally {
      this.pointerSelecting = false;
    }
    // The end of a composition can have moved the text, and the next place of the pointer is read from what is drawn.
    if (holds) this.draw();
  }

  private syncTextarea(): void {
    this.textareaStale = false;
    this.input.write(this.session.sync());
  }

  private pointerDown(kind: string): void {
    const touch = kind !== 'mouse';
    if (!touch) this.hideInsertion();
    if (touch && this.choseStop) {
      this.choseStop = false;
      this.invalidate();
    }
    if (touch === this.touchMode) return;
    this.touchMode = touch;
    this.invalidate();
  }

  private showInsertion(): void {
    this.insertionShown = true;
    this.fadeInsertionLater();
    this.invalidate();
  }

  // The handle fades 4 s after the last touch on it, menu open or not, as Android does.
  private fadeInsertionLater(): void {
    clearTimeout(this.insertionTimer);
    this.insertionTimer = setTimeout(() => this.hideInsertion(), INSERTION_HANDLE_MS);
  }

  private hideInsertion(): void {
    clearTimeout(this.insertionTimer);
    if (!this.insertionShown) return;
    this.insertionShown = false;
    this.invalidate();
  }

  // The handle under a touch down. Its drag keeps the finger's offset below the handle and the other end fixed.
  private handleAt(x: number, y: number): HandleKind | null {
    const kind = this.handles.hit(x, y);
    if (!kind) return null;
    // A handle under a finger never fades. Its 4 s start again when the drag ends.
    if (kind === 'insertion') clearTimeout(this.insertionTimer);
    const { anchor, head } = this.core.selection;
    const fixed = kind === 'start' ? Math.max(anchor, head) : Math.min(anchor, head);
    this.handleDrag = { dy: y - this.handles.top(kind), fixed };
    this.hideMenu();
    this.handles.dragging = true;
    return kind;
  }

  // A handle under the finger reads the text at the middle of the row it points at, so the finger never covers it.
  private moveHandle(kind: HandleKind, x: number, y: number): void {
    const drag = this.handleDrag;
    if (!drag) return;
    const offset = this.offsetAt(x, y - drag.dy - this.rowHeight / 2, true);
    if (offset === null) return;
    if (kind !== 'insertion') {
      this.pointerSelect(drag.fixed, offset);
      return;
    }
    this.pointerSelect(offset, offset);
    // Held, the handle never fades: endHandleDrag starts its 4 s.
    this.insertionShown = true;
    this.invalidate();
  }

  private showMenu(at?: { x: number; y: number }): void {
    this.menuAt = at ?? null;
    this.menu.show();
    this.invalidate();
  }

  private hideMenu(): void {
    this.menu.hide();
  }

  // The menu's anchor in page coordinates: a right click's pointer, else the ends in view and, as Android, room for their handles even once faded.
  private menuAnchor(from: number, to: number, rootBox: DOMRect, handles: boolean): Rect | null {
    if (this.menuAt) return { ...this.menuAt, width: 0, height: 0 };
    const view = this.visibleBox();
    let out: Rect | null = null;
    for (const offset of from === to ? [from] : [from, to]) {
      const r = this.caretRect(offset, rootBox);
      if (!r) continue;
      const x = r.x + rootBox.left;
      const y = r.y + rootBox.top;
      if (y + r.height <= view.top || y >= view.bottom || x < view.left - 1 || x > view.right + 1)
        continue;
      if (!out) {
        out = { x, y, width: 1, height: r.height };
        continue;
      }
      const left = Math.min(out.x, x);
      const top = Math.min(out.y, y);
      const right = Math.max(out.x + out.width, x + 1);
      const bottom = Math.max(out.y + out.height, y + r.height);
      out = { x: left, y: top, width: right - left, height: bottom - top };
    }
    if (out && handles) out.height += HANDLE_HEIGHT;
    // A selection that runs past both edges of the view keeps its menu, clamped to the view as Android does.
    if (!out && from < to && this.selectionInView(from, to, view))
      out = {
        x: view.left,
        y: view.top,
        width: view.right - view.left,
        height: view.bottom - view.top,
      };
    return out;
  }

  // Whether a drawn line of the range meets the view, which a scrolling element around the editor can clip.
  private selectionInView(from: number, to: number, view: Box): boolean {
    const { first, last } = this.visibleLines();
    const end = Math.min(last, this.core.lineAt(to));
    for (let line = Math.max(first, this.core.lineAt(from)); line <= end; line++) {
      const el = this.attached.has(line) ? this.cache.get(line)?.el : undefined;
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom > view.top && r.top < view.bottom) return true;
    }
    return false;
  }

  // The textarea at the caret, kept above the keyboard under avoidKeyboard so the browser's scroll to a focused field never moves the page.
  private placeInput(x: number, y: number): void {
    this.input.place(x, this.clampInput ? Math.max(0, Math.min(y, this.inputLimit)) : y);
  }

  // The editor's box where it meets the visual viewport, which the keyboard can shrink and pan.
  private menuArea(rootBox: DOMRect): Rect {
    const vv = typeof visualViewport === 'undefined' ? null : visualViewport;
    const top = Math.max(rootBox.top, vv ? vv.offsetTop : 0);
    const bottom = Math.min(rootBox.bottom, vv ? vv.offsetTop + vv.height : innerHeight);
    const left = Math.max(rootBox.left, vv ? vv.offsetLeft : 0);
    const right = Math.min(rootBox.right, vv ? vv.offsetLeft + vv.width : innerWidth);
    return { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
  }

  // A menu action the clipboard refused, reported without failing the page.
  private clipboardFailed(action: Promise<void>): void {
    action.catch((e) => console.warn('[codepad]', e));
  }

  // Whether the ends take handles, drawn or faded: after a touch, while the editor has the focus or the finger.
  private touchHandles(): boolean {
    const touched = this.touchMode && !this.choseStop;
    return touched && (this.input.focused || this.pointer.holdsTouch);
  }

  // The handles a touch shows, each at its end's row in the text layer, read before the draw writes.
  private handleEnds(from: number, to: number, rootBox: DOMRect, layer: DOMRect): HandleEnds {
    if (!this.touchHandles()) return {};
    if (from === to && !this.insertionShown) return {};
    const view = this.visibleBox();
    const at = (offset: number): Rect | undefined => {
      const r = this.caretRect(offset, rootBox);
      if (!r) return undefined;
      const x = r.x + rootBox.left;
      const y = r.y + rootBox.top;
      if (y + r.height <= view.top || y >= view.bottom) return undefined;
      if (x < view.left - 1 || x > view.right + 1) return undefined;
      return { x: x - layer.left, y: y - layer.top, width: r.width, height: r.height };
    };
    if (from === to) return { insertion: at(from) };
    return { start: at(from), end: at(to) };
  }

  // The offset of the drawn text under a page point, or null when the point is not on a line.
  private textOffsetAt(clientX: number, clientY: number): number | null {
    const d = document as Document & {
      caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null;
      caretRangeFromPoint?(x: number, y: number): Range | null;
    };
    let node: Node | null = null;
    let offset = 0;
    const position = d.caretPositionFromPoint?.(clientX, clientY);
    if (position) {
      node = position.offsetNode;
      offset = position.offset;
    } else {
      const range = d.caretRangeFromPoint?.(clientX, clientY);
      if (range) {
        node = range.startContainer;
        offset = range.startOffset;
      }
    }
    const el = (node instanceof Element ? node : node?.parentElement)?.closest('[data-line]');
    if (!node || !(el instanceof HTMLElement) || !this.textLayer.contains(el)) return null;
    // Over an empty line the browser snaps to the nearest text, so a point off this line's rows goes to the row lookup.
    const box = el.getBoundingClientRect();
    if (clientY < box.top || clientY >= box.bottom) return null;
    const line = Number(el.dataset.line);
    const column = columnOf(el, node, offset);
    return this.core.lineStart(line) + Math.min(column, this.core.line(line).length);
  }

  // A point beside a row, or below the last line, finds the drawn row by height. With clamp, past every drawn line takes the nearest one.
  private offsetBeside(clientX: number, clientY: number, clamp: boolean): number | null {
    let top: { line: number; r: DOMRect } | null = null;
    let bottom: { line: number; r: DOMRect } | null = null;
    for (const [line, entry] of this.cache) {
      if (!this.attached.has(line)) continue;
      const r = entry.el.getBoundingClientRect();
      if (clientY >= r.top && clientY < r.bottom) return this.besideRow(line, r, clientX, clientY);
      if (!top || line < top.line) top = { line, r };
      if (!bottom || line > bottom.line) bottom = { line, r };
    }
    if (!top || !bottom || clientY >= bottom.r.bottom) {
      if (!clamp || !bottom || bottom.line === this.core.lineCount - 1) return this.core.length;
      return this.besideRow(bottom.line, bottom.r, clientX, bottom.r.bottom - 1);
    }
    if (clamp && clientY < top.r.top) return this.besideRow(top.line, top.r, clientX, top.r.top);
    return null;
  }

  // The column nearest x on the row of a drawn line under y.
  private besideRow(line: number, r: DOMRect, clientX: number, clientY: number): number {
    const rows = Math.max(1, Math.round(r.height / this.rowHeight));
    const row = Math.min(rows - 1, Math.max(0, Math.floor((clientY - r.top) / this.rowHeight)));
    return this.core.lineStart(line) + this.columnAt(line, row, clientX - r.left);
  }

  // A keyboard edit or caret move shows the caret, a selection the page wrote back does not.
  private applyInput(edit: () => void): void {
    const start = probing ? performance.now() : 0;
    const revision = this.core.revision;
    const before = this.core.selection;
    this.inputting = true;
    try {
      this.apply(edit);
    } finally {
      this.inputting = false;
    }
    const after = this.core.selection;
    if (
      this.core.revision === revision &&
      after.anchor === before.anchor &&
      after.head === before.head
    )
      return;
    if (this.core.revision !== revision) this.pointer.endWait();
    this.revealing = true;
    if (probing) probeKey(this, performance.now() - start);
  }

  // The selected text for copy or cut. A cut deletes it, except under readOnly.
  private clipboard(cut: boolean): string | null {
    const { anchor, head } = this.core.selection;
    const from = Math.min(anchor, head);
    const to = Math.max(anchor, head);
    if (this.destroyed || from === to) return null;
    const text = this.core.text(from, to);
    if (cut && !this.o.readOnly) this.perform((at) => this.core.inputReplace(at(from), at(to), ''));
    return text;
  }

  // A hardware key the editor runs itself. True when the browser must not act on it.
  private keyDown(e: KeyboardEvent): boolean {
    if (this.destroyed) return false;
    // A key during a drag acts on the selection the drag made, so the textarea takes it first.
    if (this.textareaStale) this.syncTextarea();
    this.completions.keyDown(e);
    if (!e.repeat && e.key === this.takenKey) this.takenKey = null;
    // A key that is held did its one thing, but for those that go through the list.
    const held = e.repeat && e.key === this.takenKey;
    const once = held && !/^(Arrow|Page)/.test(e.key);
    const taken = !once && this.completions.open && this.listKey(e);
    if (taken || held || (this.snippet.active && this.stopKey(e))) {
      // Escape closes the list or ends the snippet, and not the dialog around the editor.
      e.stopPropagation();
      this.takenKey = e.key;
      return true;
    }
    const command = keyCommand(e, MAC);
    if (!command) return false;
    switch (command.kind) {
      case 'suggest':
        if (!this.listListens) return false;
        this.showCompletions();
        return true;
      case 'move':
        this.perform(() => this.core.move(command.unit, command.forward, command.extend));
        return true;
      case 'vertical':
        this.vertical(command.by === 'page', command.forward, command.extend);
        return true;
      case 'selectAll':
        this.apply(() => this.core.selectAll());
        return true;
    }
    if (this.o.readOnly) return false;
    const kind = command.kind;
    this.perform(() => {
      if (kind === 'tab') this.core.tab();
      else if (kind === 'shiftTab') this.core.shiftTab();
      else if (kind === 'undo') this.core.undo();
      else this.core.redo();
    });
    return true;
  }

  // A key of the open suggestion list. False when it does what it does without one.
  private listKey(e: KeyboardEvent): boolean {
    const key = completionKey(e);
    if (!key) return false;
    const result = this.completions.key(key, this.suggestionsView?.pageRows);
    if (result === 'handled') this.suggestionsView?.movedByKey();
    return result === 'accept' ? this.acceptCompletion(-1) : result === 'handled';
  }

  // A key of the placeholders, once an open list passed on it. False when it does what it does without them.
  private stopKey(e: KeyboardEvent): boolean {
    const key = snippetKey(e);
    if (key !== 'end') return key !== null && this.moveStop(key === 'next');
    this.endSnippet();
    return true;
  }

  // Selects the next placeholder or the one before, and takes the focus. False without a snippet.
  moveStop(forward: boolean): boolean {
    if (this.destroyed || !this.snippet.active) return false;
    let moved = false;
    this.perform(() => {
      moved = this.core.snippets.move(forward);
    });
    if (moved) this.choseStop = true;
    if (moved && !this.focused) this.focus();
    return moved;
  }

  // The text and the selection stay.
  private endSnippet(): void {
    if (this.snippet.active) this.apply(() => this.core.snippets.end());
  }

  private drawList(on: boolean): void {
    if (on === (this.suggestionsView !== null)) return;
    this.suggestionsView?.destroy();
    this.suggestionsView = on
      ? new SuggestionsView(this.m, this.root, this.input, this.completions, {
          options: () => this.o,
          wordBox: (start, end) => this.wordBox(start, end),
          accept: (id) => this.acceptItem(() => this.completions.acceptId(id)),
          tapTaken: (x, y, time) => this.pointer.tapTaken(x, y, time),
          tapRepeats: (x, y, time) => this.pointer.tapRepeats(x, y, time),
          snippet: () => this.snippet.current,
          next: () => this.moveStop(true) && this.snippet.active,
          wake: requestPump,
        })
      : null;
  }

  // Opens the list at the caret and takes the focus, which a press on the app's button may have moved.
  showCompletions(): void {
    if (this.destroyed || !this.listListens) return;
    this.pressUsed = true;
    if (!this.focused) this.focus();
    // A list at a caret out of view has no place an app could use, and the next scroll would close it.
    this.revealSelection();
    // Another list than the one that may have closed since the last frame.
    if (!this.completions.open) this.listSeen = false;
    this.completions.show();
  }

  hideCompletions(): void {
    if (!this.destroyed) this.completions.hide();
  }

  selectCompletion(index: number): void {
    if (this.destroyed) return;
    this.pressUsed = true;
    this.completions.select(index);
  }

  // The focus comes back from the list an app draws, so typing goes on. True when it accepted.
  acceptCompletion(index: number): boolean {
    return this.acceptItem(() => this.completions.accept(index));
  }

  private acceptItem(accept: () => boolean): boolean {
    if (this.destroyed || !this.completions.open) return false;
    let accepted = false;
    this.perform(() => {
      accepted = accept();
      if (accepted) this.snippet.sync(true);
    });
    if (accepted) this.choseStop = true;
    if (accepted && !this.focused) this.focus();
    return accepted;
  }

  answerCompletions(id: number, answer: PackedAnswer): void {
    if (!this.destroyed) this.completions.answer(id, answer);
  }

  // Nobody types here any more, so the list and the snippet end.
  private focusLeft(): void {
    if (this.destroyed || this.focused) return;
    this.completions.hide();
    // Chrome blurs the textarea while a finger selects, and its release focuses it again.
    if (!this.pointer.holdsTouch) this.endSnippet();
  }

  private listenForList(on: boolean): void {
    if (on === this.listListens) return;
    this.listListens = on;
    const change = on ? 'addEventListener' : 'removeEventListener';
    document[change]('mousedown', this.onPagePress, true);
    for (const end of ['mouseup', 'dragend']) document[change](end, this.onPageRelease, true);
    this.input.textarea[change]('keyup', this.onKeyUp);
  }

  // Runs an edit or a move from a key or the ref, then shows the caret.
  private perform(edit: Edit, typed = false): void {
    this.hideMenu();
    this.pointer.endWait();
    this.revealing = true;
    this.pressUsed = true;
    this.apply(edit, typed);
  }

  // Moves the caret by rows or by a page of rows, back to the same x after a shorter line.
  private vertical(page: boolean, forward: boolean, extend: boolean): void {
    const pageRows = Math.max(1, Math.floor(this.layout.viewportHeight / this.rowHeight));
    const rows = (page ? pageRows : 1) * (forward ? 1 : -1);
    const { anchor, head } = this.core.selection;
    const target = this.mover.target(this.core, this.geometry, head, rows);
    this.movingVertically = true;
    try {
      this.perform((at) => this.core.setSelection(at(extend ? anchor : target), at(target)));
    } finally {
      this.movingVertically = false;
    }
  }

  // As typed on the keyboard: auto close, indentation on a newline. Nothing under readOnly.
  typeText(text: string): void {
    if (this.destroyed || this.o.readOnly || text === '') return;
    this.perform(() => this.core.typeText(text), true);
  }

  // Backspace, an empty auto closed pair in one go. Nothing under readOnly.
  deleteBackward(): void {
    if (this.destroyed || this.o.readOnly) return;
    this.perform(() => this.core.backspace());
  }

  deleteForward(): void {
    if (this.destroyed || this.o.readOnly) return;
    this.perform(() => this.core.delete());
  }

  // Moves the caret like the matching key, under readOnly too.
  moveCaret(direction: CaretDirection, extend: boolean): void {
    if (this.destroyed) return;
    const move = MOVES[direction];
    if (move) {
      this.perform(() => this.core.move(move[0], move[1], extend));
      return;
    }
    const page = direction === 'pageUp' || direction === 'pageDown';
    this.vertical(page, direction === 'down' || direction === 'pageDown', extend);
  }

  // The column nearest x (pixels from the line's left) on a row of a line, laid out first when not drawn.
  columnAt(line: number, rowInLine: number, x: number): number {
    if (this.destroyed) return 0;
    const el = this.lineEl(line);
    const text = this.core.line(line);
    const length = text.length;
    const rowOf = (c: number) => this.pointIn(el, c).row;
    const xOf = (c: number) => this.pointIn(el, c).x;
    // Rows only grow along a line, and x along a row.
    const first = firstWhere(0, length + 1, (c) => rowOf(c) >= rowInLine);
    if (first > length) return length;
    const last = firstWhere(first, length + 1, (c) => rowOf(c) > rowInLine) - 1;
    let column = first;
    if (RTL_TEXT.test(text.slice(first, last + 1))) {
      // x does not grow along a row that holds right to left text, so every column is measured.
      for (let c = first + 1; c <= last; c++)
        if (Math.abs(xOf(c) - x) < Math.abs(xOf(column) - x)) column = c;
    } else {
      const at = firstWhere(first, last + 1, (c) => xOf(c) >= x);
      column = at;
      if (at > last) column = last;
      else if (at > first && x - xOf(at - 1) < xOf(at) - x) column = at - 1;
    }
    const unit = text.charCodeAt(column);
    // Never between the two halves of an emoji.
    if (column > 0 && unit >= 0xdc00 && unit <= 0xdfff) column--;
    return column;
  }

  // The element a line is measured in: the drawn one when it holds the current text, else a hidden copy.
  private lineEl(line: number): HTMLDivElement {
    const text = this.core.line(line);
    const entry = this.cache.get(line);
    if (entry && this.attached.has(line) && entry.text === text) return entry.el;
    let copy = this.measuring.get(line);
    if (copy && copy.text !== text) {
      copy.el.remove();
      copy = undefined;
    }
    if (!copy) {
      const el = this.makeLine();
      this.paint(el, text, null);
      el.style.visibility = 'hidden';
      el.style.top = '0px';
      el.style.left = `${this.layout.textAreaLeft + this.layout.textPadding}px`;
      el.style.width = this.o.softWrap ? `${this.layout.wrapWidth}px` : '';
      this.textLayer.append(el);
      copy = { el, text };
      this.measuring.set(line, copy);
    }
    return copy.el;
  }

  // The caret at a column of a line element, in pixels from its left edge and in rows from its top.
  private pointIn(el: HTMLElement, column: number): { x: number; row: number } {
    const box = el.getBoundingClientRect();
    const edge = caretEdge(el, column);
    const middle = edge.top + edge.height / 2 - box.top;
    return { x: edge.x - box.left, row: Math.max(0, Math.floor(middle / this.rowHeight)) };
  }

  private safely(call: () => void): void {
    try {
      call();
    } catch (e) {
      queueMicrotask(() => {
        throw e;
      });
    }
  }

  // The caret, composing underline and selection, every read before every write so the page lays out once.
  private drawInput(): void {
    const box = this.textLayer.getBoundingClientRect();
    const { anchor, head } = this.core.selection;
    const rootBox = this.root.getBoundingClientRect();
    const caret = this.caretRect(head, rootBox);
    this.drawnCaret = caret;
    const caretLine = this.cache.get(this.core.lineAt(head))?.el;
    // Without soft wrap every line is one row.
    this.drawnCaretRow =
      this.o.softWrap && caret && caretLine
        ? Math.max(
            0,
            Math.round(
              (caret.y + rootBox.top - caretLine.getBoundingClientRect().top) / this.rowHeight,
            ),
          )
        : 0;
    const composing = this.session.composing;
    const bars = composing ? this.rangeRects(composing.start, composing.end) : [];
    const from = Math.min(anchor, head);
    const to = Math.max(anchor, head);
    const selected = from < to ? this.rangeRects(from, to) : [];
    const writeDecorations = this.planDecorations();
    const writeStops = this.snippet.active || this.stopMarks.size > 0 ? this.planStops() : null;
    const writeMatches = this.planMatches(rootBox, from, to);
    const writeBrackets = this.planBrackets();
    const ends = this.handleEnds(from, to, rootBox, box);
    const menuAnchor = this.menu.shown
      ? this.menuAnchor(from, to, rootBox, this.touchHandles())
      : null;
    const menuArea = this.menu.shown ? this.menuArea(rootBox) : null;
    const layout = this.layout;
    const handleHeight = Math.max(
      layout.insetTop + layout.contentHeight + layout.insetBottom,
      this.scroller.clientHeight,
    );
    if (caret && this.input.focused) {
      put(this.caretEl, 'display', 'block');
      put(
        this.caretEl,
        'left',
        `${Math.min(caret.x + rootBox.left - box.left, this.contentWidth - CARET_WIDTH)}px`,
      );
      put(this.caretEl, 'top', `${caret.y + rootBox.top - box.top}px`);
      put(this.caretEl, 'height', `${caret.height}px`);
      put(this.caretEl, 'background', this.css.cursor);
      this.placeInput(caret.x, caret.y);
    } else {
      put(this.caretEl, 'display', 'none');
    }
    if (bars.length || this.composingLayer.childElementCount) {
      this.composingLayer.replaceChildren(
        ...bars.map((r) => {
          const bar = div(
            `position:absolute;left:${r.left - box.left}px;top:${r.bottom - box.top - 2}px;width:${r.width}px;height:2px;background:${this.css.cursor};`,
          );
          bar.dataset.composing = '';
          return bar;
        }),
      );
    }
    if (selected.length || this.selectionLayer.childElementCount) {
      this.selectionLayer.replaceChildren(
        ...selected.map((r) =>
          div(
            `position:absolute;left:${r.left - box.left}px;top:${r.top - box.top}px;width:${Math.max(r.width, 4)}px;height:${r.height}px;background:${this.css.selection};`,
          ),
        ),
      );
    }
    writeDecorations();
    writeStops?.();
    writeMatches();
    writeBrackets();
    this.handles.place(ends, this.css.cursor, handleHeight);
    if (menuArea) {
      const css = this.css;
      const theme = {
        background: css.background,
        foreground: css.foreground,
        border: css.gutterForeground,
      };
      this.menu.place(menuAnchor, menuArea, theme);
    }
  }

  // The page boxes of the document range on the lines that are drawn.
  private rangeRects(start: number, end: number): DOMRect[] {
    const out: DOMRect[] = [];
    const first = this.core.lineAt(start);
    const last = this.core.lineAt(end);
    for (let line = first; line <= last; line++) {
      const entry = this.cache.get(line);
      if (!entry || !this.attached.has(line)) continue;
      const lineStart = this.core.lineStart(line);
      const a = Math.max(start, lineStart) - lineStart;
      const b = Math.min(end, lineStart + entry.text.length) - lineStart;
      out.push(...this.columnRects(entry, a, b));
    }
    return out;
  }

  // The page boxes of columns a to b of a drawn line, read per text node so an underline span's padded box is left out.
  private columnRects(entry: Entry, a: number, b: number, runs = textRuns(entry.el)): DOMRect[] {
    const range = document.createRange();
    const rects: DOMRect[] = [];
    for (const { node, at } of runs) {
      const end = at + node.data.length;
      if (end <= a || at >= b) continue;
      range.setStart(node, Math.max(a, at) - at);
      range.setEnd(node, Math.min(b, end) - at);
      for (const r of range.getClientRects()) if (r.width > 0) rects.push(r);
    }
    // An empty part of a line inside the selection still shows a little.
    if (rects.length === 0) {
      const [sn, so] = textPoint(entry.el, a);
      const [en, eo] = textPoint(entry.el, b);
      range.setStart(sn, so);
      range.setEnd(en, eo);
      rects.push(range.getBoundingClientRect());
    }
    return rects;
  }

  // Plans one layer line by line: a line whose element and marks are unchanged keeps its box and moves with the line.
  private planLines(
    layer: HTMLElement,
    marks: Map<Entry, LineMarks>,
    wanted: Map<number, string>,
    build: (line: number, entry: Entry, lineBox: DOMRect) => Element[],
  ): () => void {
    const old = new Map(marks);
    const added: HTMLElement[] = [];
    marks.clear();
    for (const [line, desc] of wanted) {
      const entry = this.cache.get(line);
      if (!entry || entry.stale || !this.attached.has(line)) continue;
      const prev = old.get(entry);
      if (prev && prev.desc === desc) {
        old.delete(entry);
        prev.line = line;
        marks.set(entry, prev);
        continue;
      }
      const box = div('position:absolute;');
      box.append(...build(line, entry, entry.el.getBoundingClientRect()));
      marks.set(entry, { line, desc, box });
      added.push(box);
    }
    const layout = this.layout;
    const left = `${layout.textAreaLeft + layout.textPadding}px`;
    const places = [...marks.values()].map(
      (m) => [m.box, `${layout.lineTop(m.line) + layout.scrollY}px`] as const,
    );
    return () => {
      for (const m of old.values()) m.box.remove();
      for (const [box, top] of places) {
        put(box, 'top', top);
        put(box, 'left', left);
      }
      if (added.length > 0) layer.append(...added);
    };
  }

  // Scrolls so the line is at the top of the editor, or of the page when the editor does not scroll.
  scrollToLine(line: number, animated = false): void {
    if (this.destroyed) return;
    this.lineScroll = animated ? { line, from: this.scrollNow(), start: performance.now() } : null;
    if (!animated) this.scrollTo(this.lineTarget(line));
    this.invalidate();
  }

  // The scroll that puts line at the top, read again every frame so rows measured on the way move it, as native.
  private lineTarget(line: number): number {
    const top = this.layout.insetTop + this.layout.rowStart(line) * this.rowHeight;
    if (this.o.scrollEnabled) return Math.min(top - this.layout.insetTop, this.layout.maxScrollY);
    const host = this.pageScroller();
    const viewTop = host ? host.getBoundingClientRect().top + host.clientTop : 0;
    return (
      this.root.getBoundingClientRect().top - viewTop + (host?.scrollTop ?? window.scrollY) + top
    );
  }

  // The keyboard counts as up while the textarea holds the focus after a touch: with resizes-content no viewport shows it.
  // A readonly textarea opens none.
  private keyboardUp(): boolean {
    return this.touchMode && this.input.focused && !this.o.readOnly;
  }

  // The room of the strip any letter can bring, after the end of a press, or the text would move under the pointer.
  private stripRoom(): number {
    if (!this.pointer.pressed)
      this.roomKept = this.input.focused ? (this.suggestionsView?.stripRoom() ?? 0) : 0;
    return this.roomKept;
  }

  // How far above the keyboard the caret stays: over the app's own bar and the strip.
  private keyboardRaise(): number {
    return Math.max(0, this.o.keyboardOffset) + this.stripRoom();
  }

  // The top of the keyboard, or of what a strip stands on without one, in page coordinates. NO_KEYBOARD without either.
  private keyboardTop(): number {
    const stands = this.keyboardUp() || this.stripRoom() > 0;
    return stands ? Math.floor(Math.min(keyboardTopIn(), NO_KEYBOARD)) : NO_KEYBOARD;
  }

  // Follows the page scroller's size while a focused page-mode editor keeps its caret in view. The window has resize.
  private watchPageScroller(target: Element | null): void {
    if (target === this.pageWatched) return;
    this.pageResize?.disconnect();
    this.pageWatched = target;
    if (target) this.pageResize?.observe(target);
  }

  // Page mode under avoidKeyboard: scrolls the nearest scroller the least that shows the caret's row inside it and
  // above the keyboard. True when it scrolled.
  private revealInPage(): boolean {
    const o = this.o;
    if (o.scrollEnabled || !o.avoidKeyboard || !this.input.focused) return false;
    const layout = this.layout;
    const line = this.core.lineAt(this.core.selection.head);
    const rowTop =
      this.root.getBoundingClientRect().top +
      layout.scrollY +
      layout.lineTop(line) +
      this.drawnCaretRow * this.rowHeight;
    const { host, top, bottom, up, down } = this.pageBand();
    const reveal = (rangeUp: number, rangeDown: number) =>
      this.m._cp_page_reveal_delta(
        Math.floor(rowTop),
        Math.ceil(rowTop + this.rowHeight),
        Math.ceil(top),
        Math.floor(bottom),
        this.pageKeyboard,
        Math.round(this.keyboardRaise()),
        rangeUp,
        rangeDown,
      );
    const delta = reveal(Math.max(0, Math.floor(up)), Math.max(0, Math.floor(down)));
    const before = host ? host.scrollTop : window.scrollY;
    // Instant under scroll-behavior: smooth too, so the offset read next is where the reveal left the page.
    if (delta !== 0) scrollPageNow(host, before + delta);
    this.pageLeftY = host ? host.scrollTop : window.scrollY;
    this.pageLeftHost = host;
    this.pageLeftAbove = host ? scrollAbove(host) : 0;
    this.pageShort = Math.abs(this.pageLeftY - before - reveal(INT32_MAX, INT32_MAX)) > 1;
    return delta !== 0;
  }

  // The scroller a page reveal moves, the part of it the caret can show in, in page coordinates, and how far it can
  // scroll up and down.
  private pageBand(): {
    host: HTMLElement | null;
    top: number;
    bottom: number;
    up: number;
    down: number;
  } {
    const host = this.pageScroller();
    let top = 0;
    let bottom = window.innerHeight;
    let up = window.scrollY;
    let down = (document.scrollingElement ?? document.documentElement).scrollHeight - bottom - up;
    if (host) {
      top = host.getBoundingClientRect().top + host.clientTop;
      bottom = top + host.clientHeight;
      up = host.scrollTop;
      down = host.scrollHeight - host.clientHeight - up;
      // A scroller that runs past the window shows only the part inside it.
      const shownTop = Math.max(top, 0);
      const shownBottom = Math.min(bottom, window.innerHeight);
      if (shownBottom > shownTop) {
        top = shownTop;
        bottom = shownBottom;
      }
    }
    return { host, top, bottom, up, down };
  }

  // The page scroller's band as laid out and the keyboard's limit, null outside a focused page-mode editor.
  private pageRoomNow(): PageRoom | null {
    const o = this.o;
    if (o.scrollEnabled || !o.avoidKeyboard || !this.input.focused) return null;
    const host = this.pageScroller();
    let top = 0;
    let bottom = window.innerHeight;
    let above = 0;
    if (host) {
      above = scrollAbove(host);
      top = host.getBoundingClientRect().top + host.clientTop + above;
      bottom = top + host.clientHeight;
    }
    const keyboard =
      this.pageKeyboard === NO_KEYBOARD
        ? Infinity
        : this.pageKeyboard - Math.round(this.keyboardRaise());
    const offset = host ? host.scrollTop : window.scrollY;
    return {
      scroller: host,
      top,
      bottom,
      limit: Math.min(window.innerHeight, keyboard),
      above,
      offset,
    };
  }

  // Less room than the last check, both at the current scroll so scrolling never counts, or each as read for a new scroller.
  private pageRoomShrank(): boolean {
    const now = this.pageRoomNow();
    const seen = this.pageRoomSeen;
    this.pageRoomSeen = now;
    if (now === null || seen === null) return false;
    if (now.scroller !== seen.scroller)
      return roomAt(seen, seen.above) - roomAt(now, now.above) > 0.5;
    // A scroll since the last check owns the band's moves (a sticky scroller stays put): only the keyboard counts.
    const scrolled =
      Math.abs(now.above - seen.above) > 0.5 || Math.abs(now.offset - seen.offset) > 0.5;
    const band = scrolled ? { ...seen, limit: now.limit } : now;
    const lost = roomAt(seen, now.above) - roomAt(band, now.above);
    // A loss within the tolerance keeps the old room, so small steps still add up.
    if (lost > 0 && lost <= 0.5)
      this.pageRoomSeen = scrolled ? { ...now, limit: seen.limit } : seen;
    return lost > 0.5;
  }

  // A short reveal tries again only while the page and everything above it sit where the reveal left them.
  private pageStillShort(): boolean {
    if (!this.pageShort) return false;
    const host = this.pageScroller();
    const moved =
      host !== this.pageLeftHost ||
      Math.abs((host ? host.scrollTop : window.scrollY) - this.pageLeftY) > 1 ||
      Math.abs((host ? scrollAbove(host) : 0) - this.pageLeftAbove) > 1;
    if (moved) this.pageShort = false;
    return this.pageShort;
  }

  // What scrolls the editor with scrolling off: its nearest scrolling ancestor, as a ScrollView on the web, or null for the window.
  private pageScroller(): HTMLElement | null {
    const page = document.scrollingElement;
    for (
      let el = this.root.parentElement;
      el && el !== document.body && el !== page;
      el = el.parentElement
    ) {
      if (
        el.scrollHeight > el.clientHeight &&
        /auto|scroll|overlay/.test(getComputedStyle(el).overflowY)
      )
        return el;
    }
    return null;
  }

  private scrollNow(): number {
    if (this.o.scrollEnabled) return this.scroller.scrollTop;
    return this.pageScroller()?.scrollTop ?? window.scrollY;
  }

  private scrollTo(y: number): void {
    if (this.o.scrollEnabled) {
      this.scroller.scrollTop = y;
      return;
    }
    scrollPageNow(this.pageScroller(), y);
  }

  // One frame of an animated scrollToLine, eased out cubic as ScrollController.kt.
  private stepLineScroll(): void {
    const s = this.lineScroll;
    if (!s) return;
    const t = Math.min(1, (performance.now() - s.start) / LINE_SCROLL_MS);
    this.scrollTo(s.from + (this.lineTarget(s.line) - s.from) * (1 - (1 - t) ** 3));
    this.dirty = true;
    if (t < 1) requestPump();
    else this.lineScroll = null;
  }

  // Replaces the document and scrolls to its top, ending an animated scrollToLine, as native.
  setText(text: string, keepHistory: boolean): void {
    if (this.destroyed) return;
    this.lineScroll = null;
    this.apply(() => this.core.setText(text, keepHistory));
    if (this.o.scrollEnabled) {
      this.scroller.scrollTop = 0;
      this.scroller.scrollLeft = 0;
    }
  }

  // Copies the selection. Rejects when the browser refuses, and without a clipboard outside a secure origin.
  async copySelection(): Promise<void> {
    const text = this.selectedText();
    if (text) await browserClipboard().writeText(text);
  }

  // Copies the selection, then deletes it as an API edit. Nothing under readOnly, as native.
  async cutSelection(): Promise<void> {
    if (this.o.readOnly) return;
    const text = this.selectedText();
    if (!text) return;
    const { anchor, head } = this.core.selection;
    const revision = this.core.revision;
    await browserClipboard().writeText(text);
    // The delete waits on the clipboard, so it skips a selection or text that changed meanwhile.
    if (this.destroyed || this.o.readOnly || this.core.revision !== revision) return;
    const now = this.core.selection;
    if (now.anchor !== anchor || now.head !== head) return;
    this.apply(() => this.core.insertText('', 'api'));
  }

  // Puts the clipboard's text over the selection as one API edit. Nothing under readOnly, as native.
  async pasteClipboard(): Promise<void> {
    if (this.o.readOnly) return;
    const { anchor, head } = this.core.selection;
    const revision = this.core.revision;
    const text = await browserClipboard().readText();
    // The read is async, so it skips a selection or text that changed meanwhile, as cutSelection does.
    if (!text || this.destroyed || this.o.readOnly || this.core.revision !== revision) return;
    const now = this.core.selection;
    if (now.anchor !== anchor || now.head !== head) return;
    this.apply(() => this.core.insertText(text, 'api'));
  }

  private hasSelection(): boolean {
    if (this.destroyed) return false;
    const { anchor, head } = this.core.selection;
    return anchor !== head;
  }

  private selectedText(): string {
    if (this.destroyed) return '';
    const { anchor, head } = this.core.selection;
    return this.core.text(Math.min(anchor, head), Math.max(anchor, head));
  }

  // Reads the bracket pair's boxes where it changed and returns the writes, the pair cached as BracketHighlight.kt does.
  private planBrackets(): () => void {
    const snapshot = this.languageReady ? this.core.snapshot : 0;
    const head = this.core.selection.head;
    const key = this.o.matchBrackets ? `${this.core.revision}:${head}:${snapshot}` : '';
    if (key !== this.bracketPair.key) {
      // A snapshot of the current text skips brackets in strings and comments. Without one every bracket counts.
      const consistent =
        snapshot !== 0 && this.snapshotInfo(snapshot).revision === this.core.revision
          ? snapshot
          : 0;
      this.bracketPair = { key, pair: key ? this.core.bracketMatch(consistent) : null };
    }
    const columns = new Map<number, number[]>();
    for (const at of this.bracketPair.pair ?? []) {
      const line = this.core.lineAt(at);
      columns.set(line, [...(columns.get(line) ?? []), at - this.core.lineStart(line)]);
    }
    const wanted = new Map<number, string>();
    for (const [line, cols] of columns) {
      wanted.set(line, `${this.overlayVersion}|${this.css.matchingBracket}|${cols.join(',')}`);
    }
    return this.planLines(this.bracketLayer, this.bracketMarks, wanted, (line, entry, lineBox) => {
      const marks: Element[] = [];
      for (const col of columns.get(line) ?? []) {
        for (const r of this.columnRects(entry, col, col + 1)) {
          const mark = div(
            `position:absolute;left:${r.left - lineBox.left}px;top:${r.top - lineBox.top}px;width:${r.width}px;height:${r.height}px;background:${this.css.matchingBracket};`,
          );
          mark.dataset.bracket = '';
          marks.push(mark);
        }
      }
      return marks;
    });
  }

  // Reads where the placeholders stand on the lines they changed on and returns the writes. Without a snippet they go.
  private planStops(): () => void {
    if (!this.stopLayer) {
      this.stopLayer = div('position:absolute;left:0;top:0;pointer-events:none;');
      this.matchLayer.before(this.stopLayer);
    }
    const { first, last } = this.drawnWindow;
    const shown = this.snippet.active && last >= first;
    const lo = shown ? this.core.lineStart(first) : 0;
    const hi = shown ? this.core.lineEnd(last) : -1;
    const parts = new Map<number, { stop: SnippetStop; a: number; b: number }[]>();
    for (const stop of this.snippet.stops) {
      const { start, end } = stop.range;
      if (end < lo || start > hi) continue;
      const to = Math.min(this.core.lineAt(end), last);
      for (let line = Math.max(this.core.lineAt(start), first); line <= to; line++) {
        const from = this.core.lineStart(line);
        const a = Math.max(start, from) - from;
        const b = Math.min(end, this.core.lineEnd(line)) - from;
        // A line break alone has nothing to stand behind.
        if (b === a && start !== end) continue;
        const list = parts.get(line);
        if (list) list.push({ stop, a, b });
        else parts.set(line, [{ stop, a, b }]);
      }
    }
    const wanted = new Map<number, string>();
    for (const [line, list] of parts) {
      const marks = list.map(({ stop: { current, copy, last }, a, b }) =>
        [a, b, Number(current || copy), Number(last)].join(),
      );
      wanted.set(line, `${this.overlayVersion}|${marks.join(';')}`);
    }
    return this.planLines(this.stopLayer, this.stopMarks, wanted, (line, entry, lineBox) => {
      const runs = textRuns(entry.el);
      return (parts.get(line) ?? []).flatMap(({ stop, a, b }) => {
        const { fill, line: edge } = stopColors(stop, this.css.foreground);
        const look = `${fill ? `background:${fill};` : ''}${edge ? `border:1px solid ${edge};` : ''}`;
        const rects = b > a ? this.columnRects(entry, a, b, runs) : [this.emptyRect(entry, a)];
        return stopBoxes(rects, lineBox, this.rowHeight, this.textBox).map((box) => {
          const el = div(
            `position:absolute;left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px;border-radius:3px;box-sizing:border-box;${look}`,
          );
          el.dataset.stop = '';
          return el;
        });
      });
    });
  }

  // The place of the caret at a column of a drawn line, with no width.
  private emptyRect(entry: Entry, column: number): DOMRect {
    const { x, top, height } = caretEdge(entry.el, column);
    return new DOMRect(x, top, 0, height);
  }

  // Scrolls to the caret when it is out of view, to the line start too when both fit.
  revealSelection(): void {
    if (this.destroyed) return;
    this.revealing = true;
    this.invalidate();
  }

  // Decorations for the text at revision, below zero for the current text. An unknown revision keeps the set.
  setDecorations(items: Decoration[], revision: number): void {
    if (this.destroyed) return;
    this.core.setDecorations(items, revision);
    this.invalidate();
  }

  // Resolves with the count once the scan is fresh. Rejects with PCRE2's message for an invalid regex.
  setSearch(query: SearchQuery): Promise<{ count: number; limited: boolean }> {
    if (this.destroyed) return Promise.resolve({ count: 0, limited: false });
    try {
      this.search.setQuery(query);
    } catch (e) {
      this.invalidate();
      return Promise.reject(e);
    }
    this.invalidate();
    return this.whenFresh(() => ({ count: this.core.matchCount, limited: this.core.matchLimited }));
  }

  clearSearch(): Promise<void> {
    if (!this.destroyed) {
      this.search.setQuery(null);
      this.invalidate();
    }
    return Promise.resolve();
  }

  findNext(): Promise<SearchHit | null> {
    if (this.destroyed) return Promise.resolve(null);
    return this.whenFresh(() => this.find(true));
  }

  findPrevious(): Promise<SearchHit | null> {
    if (this.destroyed) return Promise.resolve(null);
    return this.whenFresh(() => this.find(false));
  }

  // Replaces the selected match and selects the next one. False when the selection is not a match.
  replaceCurrent(text: string): Promise<boolean> {
    if (this.destroyed) return Promise.resolve(false);
    return this.whenFresh(() => {
      let replaced = false as boolean;
      this.apply(() => {
        replaced = this.core.replaceCurrent(text);
      });
      if (replaced) this.revealSelection();
      return replaced;
    });
  }

  // Every match replaced as one undo step. Resolves with the count.
  replaceAll(text: string): Promise<number> {
    if (this.destroyed) return Promise.resolve(0);
    return this.whenFresh(() => {
      let count = 0;
      this.apply(() => {
        count = this.core.replaceAll(text);
      });
      return count;
    });
  }

  private find(forward: boolean): SearchHit | null {
    let hit = null as SearchHit | null;
    this.apply(() => {
      hit = forward ? this.core.findNext() : this.core.findPrevious();
    });
    if (hit) this.revealSelection();
    return hit;
  }

  // Runs once the matches belong to the current text, as native's whenSearchFresh.
  private whenFresh<T>(run: () => T): Promise<T> {
    return new Promise((resolve, reject) =>
      this.search.whenFresh(() => {
        try {
          resolve(run());
        } catch (e) {
          reject(e);
        }
      }),
    );
  }

  // The gap under line from the last draw, in the coordinates of caretRect, or null.
  gapRect(line: number): Rect | null {
    return this.drawnGaps.find((g) => g.line === line)?.rect ?? null;
  }

  // Every gap as the full width rows under its line, in the coordinates of caretRect.
  private gapRects(): GapRect[] {
    const layout = this.layout;
    const shift = this.o.scrollEnabled ? 0 : layout.scrollY;
    return layout.gaps().map((g) => ({
      line: g.line,
      rect: { x: 0, y: g.top + shift, width: layout.width, height: g.rows * this.rowHeight },
    }));
  }

  // True when a page y falls in a gap, which belongs to the app's view there.
  private inGap(clientY: number): boolean {
    if (this.drawnGaps.length === 0) return false;
    const y = clientY - this.root.getBoundingClientRect().top;
    return this.drawnGaps.some((g) => y >= g.rect.y && y < g.rect.y + g.rect.height);
  }

  // Plans the line backgrounds and the lines to paint again for their underlines, and returns the writes.
  private planDecorations(): () => void {
    const items = this.core.decorations();
    const { first, last } = this.drawnWindow;
    const layout = this.layout;
    const backgrounds: [string, string, string, string][] = [];
    for (const d of items) {
      if (d.kind !== 'lineBackground' || d.line < first || d.line > last) continue;
      backgrounds.push([
        `${layout.textAreaLeft}px`,
        `${layout.lineTop(d.line) + layout.scrollY}px`,
        `${layout.rows(d.line) * this.rowHeight}px`,
        d.color,
      ]);
    }
    // A drawn line whose underlines changed while its text did not is painted again.
    const { lines, descs } = this.underlinesByLine(items, first, last);
    const repaint: [Entry, LineUnderline[], string][] = [];
    for (let line = first; line <= last; line++) {
      const entry = this.cache.get(line);
      if (!entry || entry.stale || !this.attached.has(line)) continue;
      const desc = descs.get(line) ?? '';
      if (entry.underlines !== desc) repaint.push([entry, lines.get(line) ?? [], desc]);
    }
    return () => {
      // Each background keeps its element, so a wider line or a moved one is a style write.
      const els = this.backgroundEls;
      while (els.length > backgrounds.length) els.pop()?.remove();
      backgrounds.forEach(([left, top, height, color], i) => {
        let el = els[i];
        if (!el) {
          el = div('position:absolute;right:0;');
          el.dataset.lineBackground = '';
          this.lineBackgroundLayer.append(el);
          els.push(el);
        }
        put(el, 'left', left);
        put(el, 'top', top);
        put(el, 'height', height);
        put(el, 'background', color);
      });
      for (const [entry, under, desc] of repaint) {
        this.paint(entry.el, entry.text, entry.spans, under);
        entry.underlines = desc;
      }
    };
  }

  // The underlines on each drawn line as columns of that line, for the current decorations and text.
  private underlinesByLine(items: Decoration[], first: number, last: number): LineUnderlines {
    const key = `${this.core.decorationsVersion}:${this.core.revision}:${first}:${last}`;
    if (key === this.underlines.key) return this.underlines;
    const lines = new Map<number, LineUnderline[]>();
    for (const d of items) {
      if (d.kind !== 'underline') continue;
      const end = Math.min(this.core.lineAt(d.range.end), last);
      for (let line = Math.max(this.core.lineAt(d.range.start), first); line <= end; line++) {
        const start = this.core.lineStart(line);
        const a = Math.max(d.range.start, start) - start;
        const b = Math.min(d.range.end, this.core.lineEnd(line)) - start;
        if (b <= a) continue;
        const list = lines.get(line);
        if (list) list.push({ d, a, b });
        else lines.set(line, [{ d, a, b }]);
      }
    }
    const descs = new Map<number, string>();
    for (const [line, list] of lines) {
      descs.set(
        line,
        list
          .map((u) => `${u.a},${u.b},${u.d.color},${u.d.style},${u.d.thickness},${u.d.offset}`)
          .join(';'),
      );
    }
    this.underlines = { key, lines, descs };
    return this.underlines;
  }

  // Reads the matches' boxes on the lines where they changed and returns the writes, the selected match in the active color.
  private planMatches(rootBox: DOMRect, from: number, to: number): () => void {
    const pairs = this.search.matchesForPaint();
    const { first, last } = this.drawnWindow;
    const parts = new Map<number, [number, number, boolean][]>();
    let clipped = false;
    if (pairs.length > 0 && last >= first) {
      const lo = this.core.lineStart(first);
      const hi = this.core.lineEnd(last);
      const layout = this.layout;
      // A line longer than the screen holds paints only the matches in view.
      const screen =
        Math.ceil(layout.textAreaWidth / Math.max(1, this.charWidth)) *
        Math.ceil(layout.viewportHeight / this.rowHeight);
      let span: [number, number] | null = null;
      const shown = new Map<number, [number, number]>();
      for (let i = firstEndingAfter(pairs, lo); i * 2 < pairs.length; i++) {
        const s = pairs[i * 2] as number;
        const e = pairs[i * 2 + 1] as number;
        if (s > hi) break;
        const active = from < to && s === from && e === to;
        const end = Math.min(this.core.lineAt(e), last);
        for (let line = Math.max(this.core.lineAt(s), first); line <= end; line++) {
          const start = this.core.lineStart(line);
          const stop = this.core.lineEnd(line);
          let a = Math.max(s, start);
          let b = Math.min(e, stop);
          if (stop - start > screen) {
            clipped = true;
            let view: [number, number] | undefined;
            if (layout.wrapWidth > 0) view = span ??= this.visibleSpan(rootBox);
            else {
              view = shown.get(line);
              if (!view) {
                view = this.shownColumns(line, start, rootBox);
                shown.set(line, view);
              }
            }
            if (e < view[0] || s > view[1]) continue;
            // A wrapped match measures only its rows in view. Right-to-left text keeps the whole match, as in shownColumns.
            const over = a < view[0] || b > view[1] + 1;
            if (over && layout.wrapWidth > 0 && !RTL_TEXT.test(this.cache.get(line)?.text ?? '')) {
              a = Math.max(a, view[0]);
              b = Math.min(b, view[1] + 1);
              if (b <= a) continue;
            }
          }
          const part: [number, number, boolean] = [a - start, b - start, active];
          const list = parts.get(line);
          if (list) list.push(part);
          else parts.set(line, [part]);
        }
      }
    }
    // A clipped long line and the menu follow the window, so a page scroll draws again.
    this.listenToPage(!this.o.scrollEnabled || clipped || this.menu.shown);
    const css = this.css;
    const wanted = new Map<number, string>();
    for (const [line, list] of parts) {
      const marks = list.map(([a, b, active]) => `${a},${b},${active ? 1 : 0}`).join(';');
      wanted.set(
        line,
        `${this.overlayVersion}|${css.searchMatch}|${css.searchMatchActive}|${marks}`,
      );
    }
    return this.planLines(this.matchLayer, this.matchMarks, wanted, (line, entry, lineBox) => {
      const marks: Element[] = [];
      for (const [a, b, active] of parts.get(line) ?? []) {
        for (const r of this.columnRects(entry, a, b)) {
          const mark = div(
            `position:absolute;left:${r.left - lineBox.left}px;top:${r.top - lineBox.top}px;width:${Math.max(r.width, 2)}px;height:${r.height}px;background:${active ? css.searchMatchActive : css.searchMatch};`,
          );
          mark.dataset.match = '';
          if (active) mark.dataset.matchActive = '';
          marks.push(mark);
        }
      }
      return marks;
    });
  }

  // The first and last offsets on screen with wrap on, so a long wrapped line paints only the matches in view.
  private visibleSpan(rootBox: DOMRect): [number, number] {
    const { first, last } = this.drawnWindow;
    const lo = this.core.lineStart(first);
    const hi = this.core.lineEnd(last);
    const layout = this.layout;
    // Both probes sit on the lines' left edge, clear of an overlay scrollbar, and find the top and bottom rows in view.
    const x = rootBox.left + layout.textAreaLeft + layout.textPadding + 1;
    // The last drawn line's bottom, so a short document is hit on its text and not below it.
    const lastEl = this.attached.has(last) ? this.cache.get(last)?.el : undefined;
    const lastBottom = lastEl ? lastEl.getBoundingClientRect().bottom : Number.POSITIVE_INFINITY;
    const top = Math.max(rootBox.top, 0) + 1;
    const bottom = Math.min(rootBox.bottom, window.innerHeight, lastBottom) - 2;
    if (top >= bottom) return [0, -1];
    // A probe off the text keeps the drawn window's end on its side, so a miss widens the span.
    const a = this.textOffsetAt(x, top);
    const b = this.textOffsetAt(x, bottom);
    const reach = SPAN_ROWS * Math.ceil(layout.wrapWidth / Math.max(1, this.charWidth));
    const from = a === null ? lo : Math.max(lo, a - reach);
    const to = b === null ? hi : Math.min(hi, b + reach);
    return to < from ? [lo, hi] : [from, to];
  }

  // The offsets of an unwrapped line between the text area's edges. Right-to-left text keeps the whole line.
  private shownColumns(line: number, start: number, rootBox: DOMRect): [number, number] {
    const entry = this.attached.has(line) ? this.cache.get(line) : undefined;
    if (!entry) return [0, -1];
    if (RTL_TEXT.test(entry.text)) return [start, start + entry.text.length];
    const runs = textRuns(entry.el);
    const left = rootBox.left + this.layout.textAreaLeft;
    const right = left + this.layout.textAreaWidth;
    return [start + columnEndingAfter(runs, left), start + columnEndingAfter(runs, right) + 1];
  }

  // Scrolls to the caret, by its line's row while the line is not drawn. True when it scrolled.
  private revealCaret(): boolean {
    const caret = this.drawnCaret;
    const line = this.core.lineAt(this.core.selection.head);
    let row = this.layout.rowStart(line);
    if (caret) {
      // The caret's row inside a wrapped line, from where the browser drew it.
      row += this.drawnCaretRow;
    }
    const top = row * this.rowHeight;
    const x = caret ? caret.x - this.layout.textLeft : 0;
    return this.layout.reveal(x, top, x + 1, top + this.rowHeight);
  }

  // The caret at offset in view coordinates, or null when its line is not drawn.
  caretRect(offset: number, rootBox?: DOMRect): Rect | null {
    if (this.destroyed) return null;
    const line = this.core.lineAt(offset);
    const entry = this.cache.get(line);
    if (!entry || entry.stale || !this.attached.has(line)) return null;
    const box = rootBox ?? this.root.getBoundingClientRect();
    const edge = caretEdge(entry.el, offset - this.core.lineStart(line));
    return { x: edge.x - box.left, y: edge.top - box.top, width: 1, height: this.rowHeight };
  }

  // A word in client coordinates: its left edge, right-to-left too, and all the rows it is on.
  private wordBox(start: number, end: number): WordBox | null {
    const line = this.core.lineAt(start);
    const entry = this.attached.has(line) ? this.cache.get(line) : undefined;
    if (!entry || entry.stale) return null;
    const { top, height } = entry.el.getBoundingClientRect();
    if (height === 0) return null;
    const lineStart = this.core.lineStart(line);
    const first = charRect(entry.el, start - lineStart, true)?.rect;
    const last = charRect(entry.el, end - lineStart, false)?.rect;
    const row = this.rowHeight * drawnScale(this.root, this.root.getBoundingClientRect());
    const rowOf = (r: DOMRect) => Math.max(0, Math.floor((r.top + r.height / 2 - top) / row));
    if (start === end || !first || !last) {
      const caret = caretEdge(entry.el, start - lineStart);
      const at = rowOf(new DOMRect(caret.x, caret.top, 0, caret.height));
      return { left: caret.x, top: top + at * row, bottom: top + (at + 1) * row, line: entry.el };
    }
    const from = rowOf(first);
    const to = rowOf(last);
    return {
      left: from === to ? Math.min(first.left, last.left) : first.left,
      top: top + from * row,
      bottom: top + (to + 1) * row,
      line: entry.el,
    };
  }

  // Closes the list once a scroll of the editor, of the page or of anything between them hides the caret again.
  private followList(): void {
    const { scrollX: x, scrollY: y } = this.layout;
    const moved = this.listMoved || x !== this.listScroll.x || y !== this.listScroll.y;
    this.listMoved = false;
    this.listScroll = { x, y };
    if (this.completions.open && (moved || !this.listSeen)) {
      if (this.caretInView()) this.listSeen = true;
      else if (this.listSeen) this.completions.hide();
    }
    const { open } = this.completions;
    if (!open) this.listSeen = false;
    this.watchList(open);
  }

  // The page is listened to only while a list is open.
  private watchList(on: boolean): void {
    if (on === this.listWatched) return;
    this.listWatched = on;
    const change = on ? 'addEventListener' : 'removeEventListener';
    window[change]('scroll', this.onListScroll, {
      capture: true,
      passive: true,
    } as AddEventListenerOptions);
  }

  // Whether any of the caret's row shows, through everything around the editor that clips it.
  private caretInView(): boolean {
    const root = this.root.getBoundingClientRect();
    const caret = this.caretRect(this.core.selection.head, root);
    if (!caret) return false;
    const { clientWidth, clientHeight } = document.documentElement;
    const beside = this.o.lineNumbers ? this.gutter.getBoundingClientRect().right : 0;
    const view = clippedBy(this.scroller, {
      left: Math.max(beside, 0),
      top: 0,
      right: clientWidth,
      bottom: clientHeight,
    });
    const x = root.left + caret.x;
    const y = root.top + caret.y;
    const below = y + caret.height * drawnScale(this.root, root);
    return x >= view.left && x <= view.right && below > view.top && y < view.bottom;
  }

  visibleLines(): { first: number; last: number } {
    if (this.destroyed) return { first: 0, last: 0 };
    return { first: this.layout.firstVisibleLine(), last: this.layout.lastVisibleLine() };
  }

  // One page frame: drawn only when something changed since the last one.
  draw(): void {
    if (this.destroyed) return;
    this.drawFrame();
    this.followList();
    this.suggestionsView?.draw(this.listSeen);
    this.completions.report();
    this.snippet.report();
  }

  private drawFrame(): void {
    if (this.lineScroll) this.stepLineScroll();
    if (this.pointer.step()) requestPump();
    if (this.core.snapshotCount !== this.seenSnapshots) {
      this.seenSnapshots = this.core.snapshotCount;
      this.completions.afterSnapshot();
      this.dirty = true;
      this.loadMissed();
    }
    if (!this.dirty) return;
    this.dirty = false;
    this.dropCopies();
    this.configure();
    // A hidden element measures 0, so the lines keep the sizes they had. Showing the editor resizes it, and that draws.
    if (this.viewWidth === 0 && this.drawn) {
      this.urgent = false;
      return;
    }
    if (this.unseen && this.viewWidth > 0 && this.measureFont()) {
      this.relayout();
      this.configure();
    }
    this.restaleRefreshed();
    const caretMoved = this.revealing;
    let moved = this.frame();
    // A scrollbar this frame added or removed resized the view after configure() read it, so the frame runs again.
    if (this.scrollbarMayChange && this.viewResized()) {
      this.dropCopies();
      this.configure();
      moved = this.frame() || moved;
    }
    // A caret moved off screen scrolls into view before the paint: by row while its line is not drawn, then by x.
    for (let pass = 0; this.revealing && pass < 2; pass++) {
      if (this.drawnCaret) this.revealing = false;
      const [beforeX, beforeY] = [this.layout.scrollX, this.layout.scrollY];
      if (!this.revealCaret()) break;
      this.syncScroll();
      const caret = this.drawnCaret;
      if (caret && this.layout.scrollY === beforeY) {
        // Lines and the caret scroll with the content: only the textarea, placed in view coordinates, follows.
        const x = caret.x - (this.layout.scrollX - beforeX);
        this.drawnCaret = { ...caret, x };
        if (this.input.focused) this.placeInput(x, caret.y);
        break;
      }
      moved = this.frame();
    }
    this.revealing = false;
    // A short reveal tries again on any draw, since content can grow below the caret without a resize.
    if (caretMoved || this.pageReveal || this.pageCheck || this.pageShort) {
      // Less room can cover the caret. More room, as when the keyboard closes, leaves the page where it is and only
      // gives a short reveal another try.
      const shrank = this.pageRoomShrank();
      const reveal = caretMoved || this.pageReveal || shrank || this.pageStillShort();
      this.pageReveal = false;
      this.pageCheck = false;
      if (reveal && this.revealInPage()) moved = this.frame() || moved;
    }
    if (moved) {
      this.syncScroll();
      this.dirty = true;
    }
    // Lines first drawn while hidden have no size, so the draw that shows them makes them again.
    if (this.viewWidth === 0) this.dropLines();
    this.report();
    if (this.dirty) requestPump();
  }

  // Lays out and places the visible lines at the current scroll. True when measuring moved the layout's scroll.
  private frame(): boolean {
    const [sx, sy] = this.scrollPosition();
    this.layout.beginDraw(sx, sy);
    try {
      const frame = this.readFrame();
      const moved = this.prepare(frame);
      this.place(frame);
      // Before the caret is read, since the old caret and selection can hold the page at a scroll the core left.
      if (moved) this.syncScroll();
      this.drawnGaps = this.gapRects();
      this.drawInput();
      return moved;
    } finally {
      this.layout.endDraw();
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    // The copies that wait for the end of a composition, which the app would miss.
    if (this.session.holds) this.apply(() => {});
    this.destroyed = true;
    this.unregister();
    this.offRegistered();
    this.input.destroy();
    this.pointer.destroy();
    this.menu.destroy();
    this.scroller.removeEventListener('mousedown', this.onMouseDownEvent);
    this.listenToPage(false);
    this.offViewport();
    this.resize?.disconnect();
    this.pageResize?.disconnect();
    document.fonts?.removeEventListener?.('loadingdone', this.remeasureEvent);
    this.scroller.removeEventListener('scroll', this.onScrollEvent);
    this.scroller.removeEventListener('wheel', this.stopLineScrollEvent);
    this.root.remove();
    if (this.frameInts) this.m._free(this.frameInts);
    if (this.frameText) this.m._free(this.frameText);
    clearTimeout(this.insertionTimer);
    this.search.close();
    this.listenForList(false);
    this.watchList(false);
    this.drawList(false);
    this.completions.close();
    this.snippet.close();
    this.core.close();
    // The engine finishes closing in the pump, which may have no other editor to run for.
    requestPump();
  }

  // True when the next frame has something to draw: a change, or a snapshot not drawn yet.
  pending(): boolean {
    return !this.destroyed && (this.dirty || this.core.snapshotCount !== this.seenSnapshots);
  }

  private invalidate(): void {
    if (this.destroyed) return;
    this.dirty = true;
    requestPump();
  }

  // A new snapshot at the drawn revision is a refresh, so every cached line is queried again.
  private restaleRefreshed(): void {
    const snapshot = this.languageReady ? this.core.snapshot : 0;
    if (snapshot === this.drawnSnapshot) return;
    this.drawnSnapshot = snapshot;
    if (snapshot === 0 || this.snapshotInfo(snapshot).revision !== this.appliedRevision) return;
    for (const entry of this.cache.values()) entry.revision = -1;
  }

  // Loads languages the engine could not find, like a fence's, and refreshes once per language that registered.
  private loadMissed(): void {
    for (const name of this.core.takeMissedLanguages()) this.missed.add(name);
    if (!this.missed.size) return;
    const language = this.language;
    ensureInjected(this.m, [...this.missed]).then((ids) => {
      if (this.destroyed || this.language !== language) return;
      const fresh = ids.filter((id) => !this.refreshedFor.has(id));
      if (!fresh.length) return;
      for (const id of fresh) this.refreshedFor.add(id);
      this.missed.clear();
      this.core.refreshInjections();
      this.invalidate();
    });
  }

  private readonly remeasureEvent = () => this.remeasure();

  // A web font finished loading, maybe one of the page only. The same metrics keep the sizes of the lines out of view.
  private remeasure(): void {
    if (this.destroyed) return;
    if (this.suggestionsView) forgetWidths();
    if (this.measureFont()) this.relayout();
    else this.dropLines();
    this.invalidate();
  }

  // True when the font takes another size than at the last call, at any line height. A hidden editor keeps the last one.
  private measureFont(): boolean {
    const { charWidth, baseline, textBox } = this;
    this.unseen = this.measureWidth() === 0;
    if (this.unseen && charWidth > 0) return false;
    this.charWidth = measureChar(this.root);
    this.baseline = measureBaseline(this.root);
    this.textBox = measureTextBox(this.root);
    const { top, bottom } = this.textBox;
    return (
      differs(this.charWidth, charWidth) ||
      differs(this.baseline - top, baseline - textBox.top) ||
      differs(bottom - top, textBox.bottom - textBox.top)
    );
  }

  private listening = false;

  private listenToPage(on: boolean): void {
    if (on === this.listening) return;
    this.listening = on;
    const method = on ? 'addEventListener' : 'removeEventListener';
    window[method]('scroll', this.onPageChange, {
      capture: true,
      passive: true,
    } as AddEventListenerOptions);
    window[method]('resize', this.onPageChange);
  }

  private applyOptions(metrics: boolean): void {
    const o = this.o;
    this.overlayVersion++;
    this.css = cssTheme(o.theme);
    const font = o.fontFamily ? `"${o.fontFamily}", ${MONOSPACE}` : MONOSPACE;
    this.rowHeight = Math.max(1, Math.round(o.fontSize * o.lineHeight));
    Object.assign(this.root.style, {
      background: this.css.background,
      color: this.css.foreground,
      fontFamily: font,
      fontSize: `${o.fontSize}px`,
      lineHeight: `${this.rowHeight}px`,
      tabSize: String(o.tabSize),
      height: o.scrollEnabled ? '100%' : 'auto',
    });
    // With scrolling off the text gives the height, plus the room of a sideways scrollbar that takes space.
    this.scroller.style.position = o.scrollEnabled ? 'absolute' : 'relative';
    this.scroller.style.overflowY = o.scrollEnabled ? 'auto' : 'hidden';
    Object.assign(this.gutter.style, {
      background: this.css.gutterBackground,
      color: this.css.gutterForeground,
      display: o.lineNumbers ? 'block' : 'none',
    });
    this.activeLine.style.background = this.css.activeLine;
    this.placeholderEl.style.color = this.css.gutterForeground;
    if (metrics) {
      this.measureFont();
      this.layout.rowHeight = this.rowHeight;
      this.layout.wrap = o.softWrap;
    }
  }

  // Every line is laid out and measured again.
  private relayout(): void {
    this.dropLines();
    this.layout.resetRows();
  }

  // The next draw makes its lines again. The core keeps what it measured.
  private dropLines(): void {
    this.overlayVersion++;
    for (const entry of this.cache.values()) entry.el.remove();
    this.cache.clear();
    this.attached.clear();
  }

  private configure(): void {
    const o = this.o;
    const insets = o.contentInsets;
    const width = this.measureWidth();
    const height = this.measureHeight();
    this.viewWidth = width;
    this.viewHeight = height;
    const digits = Math.max(2, String(this.core.lineCount).length);
    const gutter = o.lineNumbers ? Math.ceil(this.charWidth * (digits + 2)) : 0;
    const before = this.layout.textAreaWidth;
    if (this.layout.gutterWidth !== gutter) this.layout.gutterWidth = gutter;
    if (this.layout.textPadding !== o.textPadding) this.layout.textPadding = o.textPadding;
    this.layout.resize(width, height);
    // An editor that sizes to its text leaves the keyboard to the page, which revealInPage scrolls.
    const pageMode = !o.scrollEnabled && o.avoidKeyboard;
    let keyboard = o.avoidKeyboard && o.scrollEnabled ? overlapOf(this.root) : 0;
    const raise = this.keyboardRaise();
    const stands = keyboard > 0 || this.keyboardUp() || this.stripRoom() > 0;
    if (o.avoidKeyboard && o.scrollEnabled && raise > 0 && stands)
      keyboard = overlapOf(this.root, raise);
    if (keyboard > this.keyboard && this.input.focused) this.revealing = true;
    this.keyboard = keyboard;
    this.clampInput = keyboard > 0 || (pageMode && this.keyboardUp());
    if (this.clampInput) this.inputLimit = visibleBottomIn(this.root) - this.rowHeight;
    const pageKeyboard = pageMode && this.input.focused ? this.keyboardTop() : NO_KEYBOARD;
    if (pageKeyboard !== this.pageKeyboard) {
      this.pageKeyboard = pageKeyboard;
      this.pageCheck = true;
    }
    this.watchPageScroller(pageMode && this.input.focused ? this.pageScroller() : null);
    const bottom = (insets.bottom ?? 0) + keyboard;
    this.layout.setInsets(insets.top ?? 0, bottom, insets.left ?? 0, insets.right ?? 0);
    const placedAt = `${this.layout.textAreaLeft}:${this.layout.insetTop}`;
    if (placedAt !== this.placedAt) {
      this.placedAt = placedAt;
      this.overlayVersion++;
    }
    // Rewrapped lines move the caret, which a page-mode editor shows, as on Android and iOS.
    if (o.softWrap && this.layout.textAreaWidth !== before) {
      this.relayout();
      this.pageReveal = true;
    }
  }

  private measureWidth(): number {
    return Math.round(this.scroller.clientWidth);
  }

  // With scrolling off the page scrolls, so the window is the view.
  private measureHeight(): number {
    return this.o.scrollEnabled ? Math.round(this.scroller.clientHeight) : window.innerHeight;
  }

  // The hidden copies were measured at the last view size.
  private dropCopies(): void {
    for (const copy of this.measuring.values()) copy.el.remove();
    this.measuring.clear();
  }

  // Reading the view lays the page out, so it runs only after a frame that may have changed a scrollbar.
  private viewResized(): boolean {
    return this.measureWidth() !== this.viewWidth || this.measureHeight() !== this.viewHeight;
  }

  // The scroll the core draws at: the editor's own, or with scrolling off where the page shows the editor.
  private scrollPosition(): [number, number] {
    this.shownScroll.x = this.scroller.scrollLeft;
    if (this.o.scrollEnabled) {
      this.shownScroll.y = this.scroller.scrollTop;
      return [this.shownScroll.x, this.shownScroll.y];
    }
    const top = this.root.getBoundingClientRect().top;
    return [this.shownScroll.x, Math.max(0, Math.round(-top))];
  }

  // A scroll write lays the page out at once, so an axis the draw did not move is left alone.
  private syncScroll(): void {
    const { scrollX: x, scrollY: y } = this.layout;
    if (this.o.scrollEnabled && y !== this.shownScroll.y) {
      this.scroller.scrollTop = y;
      this.shownScroll.y = y;
    }
    if (x !== this.shownScroll.x) {
      this.scroller.scrollLeft = x;
      this.shownScroll.x = x;
    }
  }

  private snapshotInfo(snapshot: number): { revision: number; basedOn: number } {
    const out = this.m._malloc(SNAPSHOT_INFO_INTS * 4);
    this.m._cp_snapshot_info_get(snapshot, out);
    const revision = this.m.HEAP32[out >> 2] as number;
    const basedOn = this.m.HEAP32[(out >> 2) + 1] as number;
    this.m._free(out);
    return { revision, basedOn };
  }

  // The draw's one frame call: the layout picks the lines, the frame says which need a layout and brings them.
  private readFrame(): DecodedFrame {
    const m = this.m;
    const snapshot = this.languageReady ? this.core.snapshot : 0;
    const info = snapshot ? this.snapshotInfo(snapshot) : null;
    const incremental = info !== null && info.basedOn >= 0 && info.basedOn === this.appliedRevision;
    const pairs: number[] = [];
    for (const [line, entry] of this.cache) if (!entry.stale) pairs.push(line, entry.revision);
    const entries = m._malloc(Math.max(1, pairs.length) * 4);
    m.HEAP32.set(pairs, entries >> 2);
    const lenPtr = m._malloc(4);
    try {
      for (;;) {
        if (!this.frameInts) this.growFrame(4096, 16384);
        const needed =
          m._cp_editor_frame(
            this.core.handle,
            this.layout.handle,
            snapshot,
            this.appliedRevision,
            incremental ? 1 : 0,
            entries,
            pairs.length / 2,
            this.frameInts,
            this.frameIntsCap,
            this.frameText,
            this.frameTextCap,
            lenPtr,
          ) >>> 0;
        const textLength = (m.HEAP32[lenPtr >> 2] as number) >>> 0;
        if (needed <= this.frameIntsCap && textLength <= this.frameTextCap) {
          const ints = m.HEAP32.subarray(this.frameInts >> 2, (this.frameInts >> 2) + needed);
          const text = m.HEAPU16.subarray(this.frameText >> 1, (this.frameText >> 1) + textLength);
          return decodeFrame(ints, text);
        }
        this.growFrame(
          Math.max(needed, this.frameIntsCap),
          Math.max(textLength, this.frameTextCap),
        );
      }
    } finally {
      m._free(entries);
      m._free(lenPtr);
    }
  }

  private growFrame(ints: number, units: number): void {
    const m = this.m;
    if (ints > this.frameIntsCap) {
      if (this.frameInts) m._free(this.frameInts);
      this.frameIntsCap = ints;
      this.frameInts = m._malloc(ints * 4);
    }
    if (units > this.frameTextCap) {
      if (this.frameText) m._free(this.frameText);
      this.frameTextCap = units;
      this.frameText = m._malloc(Math.max(2, units * 2));
    }
  }

  // Builds the lines the frame marks dirty and ends with the draw's measure call. True when it moved the scroll.
  private prepare(frame: DecodedFrame): boolean {
    const snapshot = this.languageReady ? this.core.snapshot : 0;
    const consistent = snapshot !== 0 && this.snapshotInfo(snapshot).revision === frame.revision;
    const revision = consistent ? frame.revision : -1;
    const fresh: [number, Entry][] = [];
    const under = this.underlinesByLine(this.core.decorations(), frame.first, frame.last);
    for (const run of frame.runs) {
      for (let line = run.lo; line <= run.hi; line++) {
        const data = run.lines[line - run.lo];
        if (!data) continue;
        const entry = this.cache.get(line);
        const desc = under.descs.get(line) ?? '';
        let spans: Int32Array | null = null;
        if (consistent) {
          spans = data.spans.length > 0 ? data.spans : null;
          if (
            entry &&
            entry.text === data.text &&
            sameSpans(entry.spans, spans) &&
            entry.underlines === desc
          ) {
            entry.revision = revision;
            if (entry.stale) {
              // The edit left the text as it was, but the core dropped the rows and the width of the line.
              entry.stale = false;
              if (!entry.el.isConnected) this.textLayer.append(entry.el);
              fresh.push([line, entry]);
            }
            continue;
          }
        } else {
          spans = this.keptSpans(line, frame.revision);
        }
        const el = entry?.el ?? this.makeLine();
        el.dataset.line = String(line);
        this.paint(el, data.text, spans, under.lines.get(line));
        // The width it wraps at, before prepare reads its height.
        el.style.width = this.o.softWrap ? `${this.layout.wrapWidth}px` : '';
        const next: Entry = { el, revision, spans, text: data.text, underlines: desc };
        this.cache.delete(line);
        this.cache.set(line, next);
        if (!el.isConnected) this.textLayer.append(el);
        fresh.push([line, next]);
      }
    }
    for (let line = frame.first; line <= frame.last; line++) {
      const entry = this.cache.get(line);
      if (entry && revision >= 0 && entry.revision !== revision && !inRuns(frame, line))
        entry.revision = revision;
    }
    if (revision >= 0) {
      this.appliedRevision = revision;
      this.urgent = false;
      this.kept = null;
    }
    const lines: number[] = [];
    for (const [line, { el }] of fresh) {
      if (this.o.softWrap) {
        lines.push(line, Math.max(1, Math.round(el.offsetHeight / this.rowHeight)), -1);
      } else {
        lines.push(line, 1, Math.ceil(el.offsetWidth));
      }
    }
    return this.layout.measure(lines, frame.first, frame.last);
  }

  // Places the window's lines, numbers and active line, and takes every other line out of the page.
  private place(frame: DecodedFrame): void {
    const layout = this.layout;
    this.drawnWindow = { first: frame.first, last: frame.last };
    const scrollY = layout.scrollY;
    const left = layout.textAreaLeft + layout.textPadding;
    const width = layout.textAreaLeft + layout.contentWidth + layout.insetRight;
    const height = layout.insetTop + layout.contentHeight + layout.insetBottom;
    // The editor's scrollbars change when a size crosses the view, and with scrolling off any height can change the page's.
    this.scrollbarMayChange =
      crosses(this.contentWidth, width, this.viewWidth) ||
      crosses(this.contentHeight, height, this.viewHeight) ||
      (!this.o.scrollEnabled && height !== this.contentHeight);
    this.contentWidth = width;
    this.contentHeight = height;
    // Relative while every line fits, so an editor that gets narrower shows no scrollbar before its next draw.
    put(this.content, 'width', layout.maxScrollX > 0 ? `${width}px` : '100%');
    // WebKit leaves a scrollbar that auto brings out of the height the text gives, so a line too wide asks for it.
    const sideways = !this.o.scrollEnabled && layout.maxScrollX > 0 ? 'scroll' : 'auto';
    put(this.scroller, 'overflow-x', this.o.softWrap ? 'hidden' : sideways);
    put(this.content, 'height', `${height}px`);
    put(this.gutter, 'width', `${layout.insetLeft + layout.gutterWidth}px`);
    put(this.gutter, 'height', `${height}px`);
    const visible = new Set<number>();
    for (let line = frame.first; line <= frame.last; line++) {
      const entry = this.cache.get(line);
      if (!entry) continue;
      visible.add(line);
      const top = layout.lineTop(line) + scrollY;
      put(entry.el, 'top', `${top}px`);
      put(entry.el, 'left', `${left}px`);
      put(entry.el, 'width', this.o.softWrap ? `${layout.wrapWidth}px` : '');
      if (!entry.el.isConnected) this.textLayer.append(entry.el);
      this.attached.add(line);
      this.number(line, top, frame.caretLine === line);
    }
    for (const line of this.attached) {
      if (visible.has(line)) continue;
      this.cache.get(line)?.el.remove();
      this.attached.delete(line);
    }
    for (const [line, el] of this.gutterLines) {
      if (visible.has(line)) continue;
      el.remove();
      this.gutterLines.delete(line);
    }
    this.evict(visible);
    const collapsed = frame.anchor === frame.head;
    const showActive = this.o.highlightActiveLine && collapsed && visible.has(frame.caretLine);
    put(this.activeLine, 'display', showActive ? 'block' : 'none');
    if (showActive) {
      put(this.activeLine, 'top', `${layout.lineTop(frame.caretLine) + scrollY}px`);
      put(this.activeLine, 'height', `${layout.rows(frame.caretLine) * this.rowHeight}px`);
    }
    const empty = frame.length === 0 && this.o.placeholder !== '';
    put(this.placeholderEl, 'display', empty ? 'block' : 'none');
    if (empty) {
      this.placeholderEl.textContent = this.o.placeholder;
      this.placeholderEl.style.top = `${layout.insetTop}px`;
      this.placeholderEl.style.left = `${left}px`;
    }
  }

  private number(line: number, top: number, active: boolean): void {
    if (!this.o.lineNumbers) return;
    let el = this.gutterLines.get(line);
    if (!el) {
      el = div('position:absolute;left:0;text-align:right;');
      this.gutter.append(el);
      this.gutterLines.set(line, el);
    }
    put(el, 'text', String(line + 1));
    put(el, 'top', `${top}px`);
    put(el, 'width', `${this.layout.insetLeft + this.layout.gutterWidth - this.charWidth}px`);
    put(el, 'color', active ? this.css.gutterActiveForeground : '');
  }

  // Keeps about three screens of laid out lines.
  private evict(visible: Set<number>): void {
    const cap = Math.max(64, 3 * (visible.size + 1));
    for (const line of this.cache.keys()) {
      if (this.cache.size <= cap) break;
      if (!visible.has(line)) this.cache.delete(line);
    }
  }

  // The room of a sideways scrollbar that takes space, which an app that sizes the editor to its text has to give it.
  private barHeight(): number {
    if (this.o.scrollEnabled || this.layout.maxScrollX === 0) return 0;
    return this.scroller.offsetHeight - this.scroller.clientHeight;
  }

  // Fires the events of this draw: content size, the first draw, then scroll.
  private report(): void {
    const layout = this.layout;
    const width = layout.textAreaLeft + layout.contentWidth + layout.insetRight;
    // The keyboard's inset is not the content's size.
    const height =
      layout.insetTop +
      layout.contentHeight +
      layout.insetBottom -
      this.keyboard +
      this.barHeight();
    if (width !== this.lastContent.width || height !== this.lastContent.height) {
      this.lastContent = { width, height };
      this.safely(() => this.o.onContentSize?.(width, height));
    }
    const gaps = JSON.stringify(this.drawnGaps);
    if (gaps !== this.reportedGaps) {
      this.reportedGaps = gaps;
      this.safely(() => this.o.onGapLayout?.(this.drawnGaps));
    }
    if (!this.drawn) {
      this.drawn = true;
      this.safely(() => this.o.onFirstDraw?.());
      if (this.o.autoFocus) this.focus();
    }
    const x = layout.scrollX;
    const y = this.o.scrollEnabled ? layout.scrollY : 0;
    if (x !== this.lastScroll.x || y !== this.lastScroll.y) {
      this.lastScroll = { x, y };
      this.safely(() => this.o.onScroll?.(x, y, layout.contentWidth, layout.contentHeight));
    }
  }

  // An empty line keeps a row of height, so a tap on it hits it and not the nearest text.
  private makeLine(): HTMLDivElement {
    return div(`position:absolute;direction:ltr;min-height:${this.rowHeight}px;`);
  }

  // Fills a line element with its text, one span per styled run, inside a span per underline over it. Runs that keep their styles only get new text.
  private paint(
    el: HTMLDivElement,
    text: string,
    spans: Int32Array | null,
    under: LineUnderline[] = [],
  ): void {
    el.style.whiteSpace = this.o.softWrap ? 'pre-wrap' : 'pre';
    el.style.overflowWrap = this.o.softWrap ? 'anywhere' : 'normal';
    const styled: PaintRun[] = [];
    let at = 0;
    if (spans) {
      for (let i = 0; i + 2 < spans.length; i += 3) {
        const start = Math.max(at, spans[i] as number);
        const end = Math.min(text.length, spans[i + 1] as number);
        if (end <= start) continue;
        if (start > at) styled.push({ key: '', text: text.slice(at, start), style: null });
        const style = this.css.token(styleName(this.m, spans[i + 2] as number));
        const key = style ? `s ${style.color} ${style.bold ? 1 : 0}${style.italic ? 1 : 0}` : 's';
        styled.push({ key, text: text.slice(start, end), style });
        at = end;
      }
    }
    if (at < text.length) styled.push({ key: '', text: text.slice(at), style: null });
    const runs: PaintPiece[] =
      under.length > 0
        ? underlinePieces(styled, under).map((p) => ({ ...p, mark: underlineMark(p.chain) }))
        : styled;
    const pieces = runs.map((run) => chunksOf(run.text));
    const old = this.painted.get(el);
    const same =
      old !== undefined &&
      old.length === runs.length &&
      old.every((r, i) => {
        const run = runs[i] as PaintPiece;
        return (
          r.key === run.key && r.mark === (run.mark ?? '') && r.parts.length === pieces[i]?.length
        );
      });
    if (same) {
      for (let i = 0; i < runs.length; i++) {
        const parts = (old[i] as PaintedRun).parts;
        const values = pieces[i] as string[];
        for (let j = 0; j < parts.length; j++) {
          const part = parts[j] as Text;
          if (part.data !== values[j]) part.data = values[j] as string;
        }
      }
      return;
    }
    const painted: PaintedRun[] = [];
    el.replaceChildren();
    // The underline spans open at this piece, outermost first, by the id each piece names.
    let open: { id: number; span: HTMLSpanElement }[] = [];
    runs.forEach((run, i) => {
      const parts = (pieces[i] as string[]).map((piece) => document.createTextNode(piece));
      const chain = run.chain ?? [];
      let keep = 0;
      while (keep < open.length && open[keep]?.id === chain[keep]?.id) keep++;
      open = open.slice(0, keep);
      for (const link of chain.slice(keep)) {
        const span = this.underlineSpan(link.u);
        (open.at(-1)?.span ?? el).append(span);
        open.push({ id: link.id, span });
      }
      const host: HTMLElement = open.at(-1)?.span ?? el;
      if (run.key === '') {
        host.append(...parts);
      } else {
        const span = document.createElement('span');
        span.append(...parts);
        if (run.style) {
          span.style.color = run.style.color;
          if (run.style.bold) span.style.fontWeight = 'bold';
          if (run.style.italic) span.style.fontStyle = 'italic';
        }
        host.append(span);
      }
      painted.push({ key: run.key, mark: run.mark ?? '', parts });
    });
    this.painted.set(el, painted);
  }

  // A span drawing one underline as its background. Padding grows its box to reach the line, and each wrapped row starts the wave again, as native.
  private underlineSpan(u: LineUnderline): HTMLSpanElement {
    const box = this.textBox;
    const layer = underlineLayer(
      u.d.color,
      u.d.style,
      u.d.thickness ?? 1,
      u.d.offset ?? 2,
      this.baseline,
      box.top,
    );
    const above = Math.max(0, Math.ceil(-layer.top));
    const below = Math.max(0, Math.ceil(layer.bottom - (box.bottom - box.top)));
    const span = document.createElement('span');
    span.dataset.underline = '';
    // The padding must not take taps from the next line.
    span.style.cssText = `pointer-events:none;box-decoration-break:clone;-webkit-box-decoration-break:clone;background-repeat:${layer.repeat};background-size:${layer.size};`;
    span.style.backgroundImage = layer.image;
    span.style.backgroundPosition = `0 ${layer.top + above}px`;
    if (above > 0) span.style.paddingTop = `${above}px`;
    if (below > 0) span.style.paddingBottom = `${below}px`;
    return span;
  }

  // Moves the cache along a batch of edits and keeps the edited lines' spans shifted until the parse catches up.
  private changed(changes: WebChange[]): void {
    if (changes.length > MAX_KEPT) {
      this.urgent = this.languageReady;
      this.kept = null;
      this.dropLines();
      return;
    }
    for (const change of changes) this.changedOnce(change);
    if (this.kept) this.kept.revision = this.core.revision;
  }

  // A letter in a linked placeholder comes as one change for each copy, each with the lines as they were then.
  private changedOnce(change: WebChange): void {
    const { line, column, removed, removedLength, inserted, insertedLength } = change;
    const last = line + lineSpan(removed) - 1;
    const added = lineSpan(inserted) - 1;
    const head = this.shownSpans(line);
    const entry = this.cache.get(line);
    // An edit inside one line moves no other line.
    if (last === line && added === 0) {
      if (!head && entry?.spans) this.urgent = true;
      if (entry) entry.stale = true;
      this.keep(line, head && shiftSpans(this.m, head, column, removedLength, insertedLength));
      return;
    }
    const inside = (at: number) => at >= line && at <= last;
    const colored =
      [...this.cache].some(([at, { spans }]) => inside(at) && spans) ||
      [...(this.kept?.spans.keys() ?? [])].some(inside);
    const enter = last === line && removedLength === 0 && added === 1 && inserted.startsWith('\n');
    if (colored && !(enter && head)) this.urgent = true;
    // What stands in front of the edit and behind it, where the lines it is on begin and end now.
    const tail = last === line ? head : this.shownSpans(last);
    const from = last === line ? column + removedLength : afterBreak(removed);
    const to = added === 0 ? column + insertedLength : afterBreak(inserted);
    const before = head && shiftSpans(this.m, head, column, REST_OF_LINE, 0);
    const behind = tail && shiftSpans(this.m, tail, 0, from, to);
    const delta = line + added - last;
    const kept = [...(this.kept?.spans ?? [])];
    this.kept?.spans.clear();
    for (const [at, spans] of kept) if (!inside(at)) this.keep(at > last ? at + delta : at, spans);
    if (added === 0) this.keep(line, Int32Array.from([...(before ?? []), ...(behind ?? [])]));
    else {
      this.keep(line, before);
      this.keep(line + added, behind);
    }
    const moved: [number, Entry][] = [];
    for (const [at, one] of this.cache) {
      if (at < line) moved.push([at, one]);
      else if (at > last) moved.push([at + delta, one]);
      else one.el.remove();
    }
    this.cache.clear();
    this.attached.clear();
    for (const [at, one] of moved) {
      one.el.dataset.line = String(at);
      this.cache.set(at, one);
      if (one.el.isConnected) this.attached.add(at);
    }
  }

  // Only lines with colors, so an editor that shows none keeps nothing.
  private keep(line: number, spans: Int32Array | null): void {
    if (!spans?.length) {
      this.kept?.spans.delete(line);
      return;
    }
    this.kept ??= { revision: this.core.revision, spans: new Map() };
    this.kept.spans.set(line, spans);
  }

  // The spans a line shows now: its cache entry, else what an edit since the last frame kept for it.
  private shownSpans(line: number): Int32Array | null {
    const entry = this.cache.get(line);
    return entry && !entry.stale ? entry.spans : (this.kept?.spans.get(line) ?? null);
  }

  private keptSpans(line: number, revision: number): Int32Array | null {
    return this.kept?.revision === revision ? (this.kept.spans.get(line) ?? null) : null;
  }
}

// The spans a piece sits in by id and look, so a repaint keeps those spans only when both hold.
function underlineMark(chain: UnderlineLink<LineUnderline>[]): string {
  return chain
    .map(({ id, u }) => `${id} ${u.d.color} ${u.d.style} ${u.d.thickness} ${u.d.offset}`)
    .join(',');
}

// The non-empty text nodes of a line element with the column each starts at.
function textRuns(el: HTMLElement): { node: Text; at: number }[] {
  const runs: { node: Text; at: number }[] = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let at = 0;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (node.data.length === 0) continue;
    runs.push({ node, at });
    at += node.data.length;
  }
  return runs;
}

// The first column whose box ends right of page x, or the line length, by bisecting one-column boxes.
function columnEndingAfter(runs: { node: Text; at: number }[], x: number): number {
  const tail = runs[runs.length - 1];
  let lo = 0;
  let hi = tail ? tail.at + tail.node.data.length : 0;
  const range = document.createRange();
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    let k = 0;
    for (let a = 0, b = runs.length - 1; a <= b; ) {
      const m = (a + b) >> 1;
      if ((runs[m] as { at: number }).at <= mid) {
        k = m;
        a = m + 1;
      } else b = m - 1;
    }
    const { node, at } = runs[k] as { node: Text; at: number };
    range.setStart(node, mid - at);
    range.setEnd(node, mid - at + 1);
    if (range.getBoundingClientRect().right <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// The text node and offset at a column of a line element.
function textPoint(el: HTMLElement, column: number): [Node, number] {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let at = 0;
  let last: Text | null = null;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (column <= at + node.data.length) return [node, column - at];
    at += node.data.length;
    last = node;
  }
  return last ? [last, last.data.length] : [el, 0];
}

// The column of a DOM point inside a line element.
function columnOf(el: HTMLElement, node: Node, offset: number): number {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let at = 0;
  for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
    if (text === node) return at + offset;
    if (node !== el && node.contains(text)) return at;
    if (node === el && el.childNodes[offset]?.contains(text)) return at;
    at += text.data.length;
  }
  return at;
}

// The caret's blink, added to the page once.
function blinkStyle(): void {
  if (document.getElementById('codepad-blink')) return;
  const style = document.createElement('style');
  style.id = 'codepad-blink';
  style.textContent = '@keyframes codepad-blink { 50% { opacity: 0; } }';
  document.head.append(style);
}

// Where an offset is after a change. One in the text that went away goes to the end of the new one at most.
function movedBy(offset: number, { start, removedLength, insertedLength }: WebChange): number {
  if (offset >= start + removedLength) return offset + insertedLength - removedLength;
  return offset > start ? Math.min(offset, start + insertedLength) : offset;
}

// Beyond the rounding a page position leaves in a measured size.
function differs(a: number, b: number): boolean {
  return Math.abs(a - b) > 0.01;
}

function measureChar(root: HTMLElement): number {
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;';
  probe.textContent = '0000000000';
  root.append(probe);
  const width = probe.getBoundingClientRect().width / 10;
  probe.remove();
  return width || 8;
}

// How many units stand behind the last line break of a text.
function afterBreak(text: string): number {
  return text.length - text.lastIndexOf('\n') - 1;
}

function lineSpan(text: string): number {
  let n = 1;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

function inRuns(frame: DecodedFrame, line: number): boolean {
  return frame.runs.some((r) => line >= r.lo && line <= r.hi);
}

function sameSpans(a: Int32Array | null, b: Int32Array | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

const RTL = /^[֐-ࣿיִ-﷿ﹰ-﻿]/;

// The caret at a column in page coordinates: the leading edge of the next character unless it reads right to left.
function caretEdge(el: HTMLElement, column: number): { x: number; top: number; height: number } {
  const next = charRect(el, column, true);
  const prev = charRect(el, column, false);
  const at = (x: number, r: DOMRect) => ({ x, top: r.top, height: r.height });
  if (next && !next.rtl) return at(next.rect.left, next.rect);
  if (prev && !prev.rtl) return at(prev.rect.right, prev.rect);
  if (next) return at(next.rect.right, next.rect);
  if (prev) return at(prev.rect.left, prev.rect);
  const box = el.getBoundingClientRect();
  return { x: box.left, top: box.top, height: 0 };
}

function crosses(from: number, to: number, view: number): boolean {
  return from > view !== to > view;
}

// The height a page band leaves the caret's row with the scroll above the scroller at above.
// Scrolls host (the window when null) to top at once, since an inline !important auto beats any page scroll-behavior.
function scrollPageNow(host: HTMLElement | null, top: number): void {
  const style = (host ?? document.documentElement).style;
  const value = style.getPropertyValue('scroll-behavior');
  const priority = style.getPropertyPriority('scroll-behavior');
  style.setProperty('scroll-behavior', 'auto', 'important');
  if (host) host.scrollTop = top;
  else window.scrollTo(window.scrollX, top);
  if (value) style.setProperty('scroll-behavior', value, priority);
  else style.removeProperty('scroll-behavior');
}

function roomAt(room: PageRoom, above: number): number {
  return Math.min(room.bottom, room.limit + above) - room.top;
}

// The scroll of the elements above el and of the window, which moves el without a layout. Nothing scrolls a fixed box.
function scrollAbove(el: Element): number {
  let above = 0;
  for (let node: Element | null = el; node; node = node.parentElement) {
    if (getComputedStyle(node).position === 'fixed') return above;
    const parent = node.parentElement;
    if (parent && parent !== document.scrollingElement) above += parent.scrollTop;
  }
  return above + window.scrollY;
}

// The first integer in [lo, hi) where test holds, or hi, for a test that stays true once it holds.
function firstWhere(lo: number, hi: number, test: (n: number) => boolean): number {
  let a = lo;
  let b = hi;
  while (a < b) {
    const mid = (a + b) >>> 1;
    if (test(mid)) b = mid;
    else a = mid + 1;
  }
  return a;
}

// The box of the character after column (forward) or before it, and whether it reads right to left.
function charRect(
  el: HTMLElement,
  column: number,
  forward: boolean,
): { rect: DOMRect; rtl: boolean } | null {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let at = 0;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const length = node.data.length;
    const inside = forward
      ? column >= at && column < at + length
      : column > at && column <= at + length;
    if (inside) {
      const i = column - at;
      const low = (c: number) => c >= 0xdc00 && c <= 0xdfff;
      const start = forward ? i : low(node.data.charCodeAt(i - 1)) && i > 1 ? i - 2 : i - 1;
      const end = forward ? (low(node.data.charCodeAt(i + 1)) ? i + 2 : i + 1) : i;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
      return { rect, rtl: RTL.test(node.data.slice(start, end)) };
    }
    at += length;
  }
  return null;
}

const styleNames = new WeakMap<CoreModule, Map<number, string>>();

function styleName(m: CoreModule, id: number): string {
  let names = styleNames.get(m);
  if (!names) {
    names = new Map();
    styleNames.set(m, names);
  }
  const cached = names.get(id);
  if (cached !== undefined) return cached;
  const out = m._malloc(256);
  const length = m._cp_style_name(id, out, 256);
  const name = m.UTF8ToString(out, Math.min(length, 255));
  m._free(out);
  names.set(id, name);
  return name;
}

function shiftSpans(
  m: CoreModule,
  spans: Int32Array,
  start: number,
  removed: number,
  inserted: number,
): Int32Array | null {
  const cap = spans.length + 6;
  const input = m._malloc(Math.max(1, spans.length) * 4);
  const out = m._malloc(cap * 4);
  try {
    m.HEAP32.set(spans, input >> 2);
    const n = m._cp_shift_spans(input, spans.length, start, removed, inserted, out, cap) >>> 0;
    if (n > cap) return null;
    return m.HEAP32.slice(out >> 2, (out >> 2) + n);
  } finally {
    m._free(input);
    m._free(out);
  }
}

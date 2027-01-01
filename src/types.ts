import type { ViewProps } from 'react-native';

export type TokenStyle = string | { color: string; bold?: boolean; italic?: boolean };

export interface Theme {
  background: string;
  foreground: string;
  gutterBackground: string;
  gutterForeground: string;
  gutterActiveForeground: string;
  activeLine: string;
  selection: string;
  cursor: string;
  matchingBracket: string;
  searchMatch: string;
  searchMatchActive: string;
  /** Keys are tree-sitter capture names; lookup falls back along dotted prefixes. */
  tokens: Record<string, TokenStyle>;
  /** The list of the completions prop. */
  popup?: PopupColors;
}

/** Colors of the suggestion list. Each one that is missing comes from the theme's other colors. */
export interface PopupColors {
  background?: string;
  foreground?: string;
  /** The names on the highlighted row, the foreground while it can be read there. */
  selectedForeground?: string;
  /** The note at the end of a row. */
  detail?: string;
  border?: string;
  /** The highlighted row. */
  selected?: string;
  /** The typed letters in a label, in bold. The highlighted row draws them in the color of its names when this one is hard to read there. */
  match?: string;
}

export interface ContentInsets {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
}

export interface Range {
  start: number;
  end: number;
}

/** head is the caret end. */
export interface Selection {
  anchor: number;
  head: number;
}

export interface Position {
  line: number;
  column: number;
}

/** Something the app draws over the text. Ranges are UTF-16 offsets, sizes dp, colors CSS strings. */
export type Decoration =
  | {
      kind: 'underline';
      range: Range;
      color: string;
      /** solid by default. */
      style?: 'solid' | 'wavy';
      /** 1 by default. */
      thickness?: number;
      /** From the baseline to the top of the line, 2 by default. */
      offset?: number;
    }
  /** rows whole rows of empty space under line, for a view the app places from onGapLayout. */
  | { kind: 'gap'; line: number; rows: number }
  /** A tint over the line's text rows, drawn above the active line highlight. */
  | { kind: 'lineBackground'; line: number; color: string };

export interface GapLayoutEvent {
  /** Every gap, sorted by line, in the same view coordinates as getCursorRect. */
  gaps: { line: number; rect: Rect }[];
}

/** View coordinates in dp. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ScrollEvent {
  x: number;
  y: number;
  contentWidth: number;
  contentHeight: number;
}

export interface SelectionChangeEvent extends Selection {
  revision: number;
}

export type ChangeOrigin = 'input' | 'api' | 'undo' | 'redo';

/** [start, end) was replaced with text. */
export interface ChangeEvent {
  start: number;
  end: number;
  text: string;
  origin: ChangeOrigin;
  revision: number;
}

/** View size in dp at which nothing scrolls, contentInsets included. */
export interface ContentSizeEvent {
  width: number;
  height: number;
}

export type CaretDirection =
  | 'left'
  | 'right'
  | 'wordLeft'
  | 'wordRight'
  | 'lineStart'
  | 'lineEnd'
  | 'documentStart'
  | 'documentEnd'
  | 'up'
  | 'down'
  | 'pageUp'
  | 'pageDown';

/** off disables keyboard suggestions, forceOff also kills composition on most keyboards, on allows autocorrect. */
export type Suggestions = 'off' | 'forceOff' | 'on';

export interface SearchQuery {
  text: string;
  /** Treat text as a regular expression, PCRE2's dialect on both platforms. Replacement text is always literal. */
  regex?: boolean;
  caseSensitive?: boolean;
  wholeWord?: boolean;
}

export interface SearchHit {
  index: number;
  total: number;
}

export type CompletionKind =
  | 'function'
  | 'method'
  | 'variable'
  | 'constant'
  | 'property'
  | 'class'
  | 'type'
  | 'module'
  | 'keyword'
  | 'snippet'
  | 'text';

/** One suggestion. Ranges are offsets in the text of the request, and follow the edits made since. */
export interface Completion {
  label: string;
  /** What accepting puts in place of the word, the label by default. */
  insertText?: string;
  /** text by default. */
  kind?: CompletionKind;
  /** A short note next to the label, such as the module it comes from. */
  detail?: string;
  /** What the typed letters are compared with, the label by default. */
  filterText?: string;
  /** Orders items that match equally well, the label by default. */
  sortText?: string;
  /** insertText holds placeholders: ${1:name}, ${1|one,two|}, and $0 for where the caret ends. Accepting selects the first one, and Tab goes to the next. Without this the text goes in to the letter. */
  snippet?: boolean;
  /** Replaced when accepted, the typed word by default. Has to hold the caret of the request. */
  range?: Range;
  /** Other edits made in the same undo step, such as an import. */
  extraEdits?: { range: Range; text: string }[];
  /** Your own data. The editor never reads it, and onCompletionsChange gives it back on the same item. */
  data?: unknown;
}

export interface CompletionRequest {
  /** The letters of the word in front of the caret, empty right after a trigger character. */
  word: string;
  /** The whole word, letters behind the caret included. Accepting an item replaces it. */
  range: Range;
  position: Position;
  /** The caret's line up to the caret. */
  textBefore: string;
  /** The language at the caret: css inside a style tag of an html file. Empty without one. */
  language: string;
  /** text is what stands between two tags or in a paragraph. */
  inside: 'code' | 'string' | 'comment' | 'text';
  reason: 'typing' | 'character' | 'manual';
  revision: number;
  /** Aborted when the answer is no longer needed. */
  signal: AbortSignal;
}

/** incomplete: ask again at the next letter instead of filtering these items. */
export type CompletionAnswer =
  | Completion[]
  | { items: Completion[]; incomplete?: boolean }
  | null
  | undefined;

export type CompletionProvider = (
  request: CompletionRequest,
) => CompletionAnswer | Promise<CompletionAnswer>;

/** auto: a strip of chips above the on-screen keyboard, a popup at the word otherwise. none: your app draws the list from onCompletionsChange. */
export type CompletionDisplay = 'auto' | 'popup' | 'strip' | 'none';

/** The texts of the list, English by default. */
export interface CompletionLabels {
  /** The row of a list opened by hand while the provider still works. */
  loading?: string;
  /** The row of a list opened by hand that found nothing. */
  empty?: string;
  /** What a screen reader says when the list opens. Called for 1 to 100, and a longer list puts its number in place of the 100. A function defined outside the component is called least. */
  count?: (n: number) => string;
  /** What a screen reader says for the kind of a row, such as function. Text says nothing by default, as most names of a file have that kind. */
  kinds?: Partial<Record<CompletionKind, string>>;
  /** The chip on the keyboard that goes to the next placeholder of a suggestion, Next by default. */
  next?: string;
  /** The same chip at the last placeholder, where it ends the snippet. Done by default. */
  done?: string;
}

export interface CompletionOptions {
  /** Your own suggestions, on top of the built-in ones. */
  provider?: CompletionProvider;
  /** Names in the file and the language's words. True by default. */
  builtIn?: boolean;
  /** Single characters that ask the provider right away, such as '.'. None by default. */
  triggerCharacters?: string[];
  /** Letters typed before the list opens, 2 by default. */
  minLength?: number;
  /** How the list shows, auto by default. */
  display?: CompletionDisplay;
  labels?: CompletionLabels;
}

/** The open list. */
export interface CompletionsEvent {
  /** The first 100 suggestions. An item of the provider is the object it returned. */
  items: Completion[];
  /** How many there are. */
  total: number;
  /** The highlighted one of all total suggestions, -1 for none. The keys keep it inside items while your app draws the list. */
  selected: number;
  /** The word that accepting replaces. */
  range: Range;
  /** Where that word starts, in the same coordinates as getCursorRect. Sent again when only this moved. */
  rect: Rect;
  /** True while the provider still works. */
  loading: boolean;
}

/** The placeholders of an accepted suggestion, while the user fills them in. */
export interface SnippetEvent {
  /** The current placeholder. It grows with what is typed in it. */
  range: Range;
  /** False on the first one. */
  hasPrevious: boolean;
  /** True when the next move ends the snippet. */
  last: boolean;
}

export interface CodeEditorProps extends ViewProps {
  initialValue?: string;
  language?: string;
  theme?: Theme;
  fontFamily?: string;
  fontSize?: number;
  lineHeight?: number;
  lineNumbers?: boolean;
  softWrap?: boolean;
  readOnly?: boolean;
  highlightActiveLine?: boolean;
  /** Paint the bracket pair at the caret, skipping brackets inside strings and comments. */
  matchBrackets?: boolean;
  placeholder?: string;
  scrollEnabled?: boolean;
  tabSize?: number;
  insertSpaces?: boolean;
  autoIndent?: boolean;
  autoCloseBrackets?: boolean;
  suggestions?: Suggestions;
  /** Focus and show the keyboard once the view is attached. */
  autoFocus?: boolean;
  /** Padding inside the scrollable area in dp. Style padding on the view is ignored. */
  contentInsets?: ContentInsets;
  /** Space in dp between the text and the left and right edges of the text area, 8 by default. */
  textPadding?: number;
  /** Keeps the caret above the keyboard: a scrolling editor insets its content by the overlap, one with scrollEnabled off scrolls its page. */
  avoidKeyboard?: boolean;
  /** Raises the keyboard's top by this much while it is up, to keep the caret above a toolbar riding the keyboard. Needs avoidKeyboard. */
  keyboardOffset?: number;
  onReady?: () => void;
  onScroll?: (e: ScrollEvent) => void;
  onSelectionChange?: (s: SelectionChangeEvent) => void;
  /** One event per committed change, including every keyboard composition update. */
  onChange?: (e: ChangeEvent) => void;
  /** Opt in: the full text after every change, which costs O(n) per edit. */
  onChangeText?: (text: string) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  /** Fires after a draw whose content size changed, at most once per frame; the first one precedes onReady. */
  onContentSizeChange?: (e: ContentSizeEvent) => void;
  /** Underlines, gaps under lines and line backgrounds. They follow edits until the next array arrives. */
  decorations?: Decoration[];
  /** The revision the decorations were computed for, from ChangeEvent.revision or getRevision(). The current text by default. */
  decorationsRevision?: number;
  /** Fires after a draw in which a gap appeared, moved or went away, scrolling included. */
  onGapLayout?: (e: GapLayoutEvent) => void;
  /** Suggestions for the word being typed: true for the built-in ones, or options with a provider. Off by default. */
  completions?: boolean | CompletionOptions;
  /** The list each time it changes, at most once per frame, and null once it closes. A list your app draws itself opens only with it. */
  onCompletionsChange?: (e: CompletionsEvent | null) => void;
  /** The placeholder the user is in after accepting a suggestion with snippet, at most once per frame, and null once at the end. Needs the completions prop. */
  onSnippetChange?: (e: SnippetEvent | null) => void;
}

export interface CodeEditorRef {
  getText(): string;
  getTextInRange(range: Range): string;
  getLength(): number;
  getLineCount(): number;
  getLine(index: number): string;
  getSelection(): Selection;
  getRevision(): number;
  offsetToPosition(offset: number): Position;
  positionToOffset(pos: Position): number;
  getCursorRect(): Rect | null;
  /** The gap under line from the last frame, in the same coordinates as getCursorRect, or null when it has none. */
  getGapRect(line: number): Rect | null;
  getVisibleLines(): { first: number; last: number };
  canUndo(): boolean;
  canRedo(): boolean;
  isFocused(): boolean;
  setText(text: string, opts?: { keepHistory?: boolean }): Promise<void>;
  setSelection(sel: Selection): Promise<void>;
  selectAll(): Promise<void>;
  scrollToLine(line: number, opts?: { animated?: boolean }): Promise<void>;
  revealSelection(): Promise<void>;
  replaceRange(range: Range, text: string): Promise<void>;
  insertText(text: string): Promise<void>;
  undo(): Promise<void>;
  redo(): Promise<void>;
  indent(): Promise<void>;
  outdent(): Promise<void>;
  cut(): Promise<void>;
  copy(): Promise<void>;
  paste(): Promise<void>;
  focus(): Promise<void>;
  blur(): Promise<void>;
  /**
   * Rejects when a regex query does not compile. `limited` is true when the regex hit PCRE2's
   * match limit, so `count` stops there.
   */
  setSearch(query: SearchQuery): Promise<{ count: number; limited: boolean }>;
  findNext(): Promise<SearchHit | null>;
  findPrevious(): Promise<SearchHit | null>;
  /** Replaces the selected match and selects the next one; false when the selection is not a match. */
  replaceCurrent(text: string): Promise<boolean>;
  /** One undo group; resolves with the number of replacements. */
  replaceAll(text: string): Promise<number>;
  clearSearch(): Promise<void>;
  /** Moves the caret like the matching hardware key; select extends the selection. Works under readOnly. */
  moveCaret(direction: CaretDirection, opts?: { select?: boolean }): Promise<void>;
  /** As typed on the keyboard: auto close, indentation on a newline, origin input; a no-op when readOnly. */
  typeText(text: string): Promise<void>;
  /** Backspace: an empty auto closed pair goes in one go; a no-op when readOnly. */
  deleteBackward(): Promise<void>;
  /** Delete; a no-op when readOnly. */
  deleteForward(): Promise<void>;
  /** Focuses the editor, scrolls to the caret and opens the list there, on an empty word too. Needs the completions prop. */
  showCompletions(): Promise<void>;
  /** Closes the list until the next word. */
  hideCompletions(): Promise<void>;
  /** Highlights an item of the last onCompletionsChange, -1 for none. */
  selectCompletion(index: number): Promise<void>;
  /** Puts an item of the last onCompletionsChange in, the highlighted one without an index. False when the list is closed. */
  acceptCompletion(index?: number): Promise<boolean>;
  /** Goes to the next placeholder of the accepted suggestion and focuses the editor, as Tab does. After the last one the caret goes to $0 and the snippet ends. False without a snippet. */
  nextSnippetStop(): Promise<boolean>;
  /** Goes back to the placeholder before, as Shift and Tab do. On the first one it stays there. False without a snippet. */
  previousSnippetStop(): Promise<boolean>;
}

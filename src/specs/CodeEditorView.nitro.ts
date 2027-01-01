import type { HybridView, HybridViewMethods, HybridViewProps } from 'react-native-nitro-modules';

export interface NativeTokenStyle {
  color: string;
  bold: boolean;
  italic: boolean;
}

// color is the letter, or a small dot without one, selectedColor the same on the highlighted row. fill is the square behind it, clear without a letter.
export interface NativeKindBadge {
  letter: string;
  color: string;
  selectedColor: string;
  fill: string;
}

// The finished colors of the suggestion list, opaque but for the fill of a badge. The selected ones are for the text of the highlighted row. match is drawn in bold.
export interface NativePopupColors {
  background: string;
  foreground: string;
  selectedForeground: string;
  detail: string;
  selectedDetail: string;
  border: string;
  selected: string;
  match: string;
  selectedMatch: string;
  // One per kind, in the order of the CP_COMPLETION kinds of codepad.h.
  badges: NativeKindBadge[];
}

export interface NativeTheme {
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
  tokens: Record<string, NativeTokenStyle>;
  // Only with completions.
  popup?: NativePopupColors;
}

export interface NativeInsets {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
}

export interface NativeSelection {
  anchor: number;
  head: number;
  revision: number;
}

export interface NativePosition {
  line: number;
  column: number;
}

export interface NativeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NativeVisibleLines {
  first: number;
  last: number;
}

export interface NativeScrollEvent {
  x: number;
  y: number;
  contentWidth: number;
  contentHeight: number;
}

// In dp, contentInsets included: the view size at which nothing scrolls.
export interface NativeContentSize {
  width: number;
  height: number;
}

export type NativeCaretDirection =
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

export type NativeChangeOrigin = 'input' | 'api' | 'undo' | 'redo';

export type NativeSuggestions = 'off' | 'forceOff' | 'on';

export interface NativeChangeEvent {
  start: number;
  end: number;
  text: string;
  origin: NativeChangeOrigin;
  revision: number;
}

export interface NativeSearchQuery {
  text: string;
  regex: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
}

// A total of 0 means no match.
export interface NativeSearchHit {
  index: number;
  total: number;
}

// limited: a regex hit PCRE2's match limit, so the count stops there.
export interface NativeSearchResult {
  count: number;
  limited: boolean;
}

export type NativeDecorationKind = 'underline' | 'gap' | 'lineBackground';

export type NativeUnderlineStyle = 'solid' | 'wavy';

// One flat struct per item, since Nitro cannot tell a variant of structs apart. Unused fields hold -1, 0 or "".
export interface NativeDecoration {
  kind: NativeDecorationKind;
  start: number;
  end: number;
  line: number;
  rows: number;
  color: string;
  style: NativeUnderlineStyle;
  thickness: number;
  offset: number;
}

export interface NativeGap {
  line: number;
  rect: NativeRect;
}

export type NativeCompletionKind =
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

export type NativeCompletionInside = 'code' | 'string' | 'comment' | 'text';

export type NativeCompletionReason = 'typing' | 'character' | 'manual';

export type NativeCompletionDisplay = 'auto' | 'popup' | 'strip' | 'none';

export interface NativeCompletionLabels {
  loading: string;
  empty: string;
  // What a screen reader says for 1 to 100 suggestions.
  counts: string[];
  // What it says for a kind, in the order of COMPLETION_KINDS.
  kinds: string[];
  // The chip on the keyboard while a snippet goes on, done when the next move ends it.
  next: string;
  done: string;
}

export interface NativeCompletionOptions {
  enabled: boolean;
  builtIn: boolean;
  // The app answers requests.
  provider: boolean;
  triggerCharacters: string;
  minLength: number;
  // Which list the editor draws, none when the app draws it.
  display: NativeCompletionDisplay;
  // Empty for a list that native does not draw.
  labels: NativeCompletionLabels;
}

// An id of 0 means that nobody waits for the last request any more.
export interface NativeCompletionRequest {
  id: number;
  // The letters in front of the caret. start and end hold the whole word.
  word: string;
  start: number;
  end: number;
  line: number;
  column: number;
  textBefore: string;
  language: string;
  inside: NativeCompletionInside;
  reason: NativeCompletionReason;
  revision: number;
}

// index is the item's place in the provider's answer, -1 for a built-in word.
export interface NativeCompletionRow {
  index: number;
  label: string;
  kind: NativeCompletionKind;
}

// The first rows of the list. selected is -1 without a highlight. rect is the start of the word, as getCursorRect gives the caret.
export interface NativeCompletions {
  open: boolean;
  rows: NativeCompletionRow[];
  total: number;
  selected: number;
  start: number;
  end: number;
  rect: NativeRect;
  loading: boolean;
}

// The current placeholder of an accepted suggestion. last: the next move ends the snippet. All is 0 or false once active is.
export interface NativeSnippet {
  active: boolean;
  start: number;
  end: number;
  hasPrevious: boolean;
  last: boolean;
}

export interface CodeEditorViewProps extends HybridViewProps {
  initialValue?: string;
  language?: string;
  theme?: NativeTheme;
  fontFamily?: string;
  fontSize?: number;
  lineHeight?: number;
  lineNumbers?: boolean;
  softWrap?: boolean;
  readOnly?: boolean;
  highlightActiveLine?: boolean;
  matchBrackets?: boolean;
  placeholder?: string;
  scrollEnabled?: boolean;
  contentInsets?: NativeInsets;
  textPadding?: number;
  avoidKeyboard?: boolean;
  keyboardOffset?: number;
  suggestions?: NativeSuggestions;
  autoFocus?: boolean;
  tabSize?: number;
  insertSpaces?: boolean;
  autoIndent?: boolean;
  autoCloseBrackets?: boolean;
  onReady?: () => void;
  onScroll?: (e: NativeScrollEvent) => void;
  onSelectionChange?: (s: NativeSelection) => void;
  onChange?: (e: NativeChangeEvent) => void;
  onChangeText?: (text: string) => void;
  // Not onFocus and onBlur: those names already exist on ViewProps with an event argument.
  onEditorFocus?: () => void;
  onEditorBlur?: () => void;
  onContentSizeChange?: (size: NativeContentSize) => void;
  decorations?: NativeDecoration[];
  // Below zero for the current text.
  decorationsRevision?: number;
  onGapLayout?: (gaps: NativeGap[]) => void;
  completions?: NativeCompletionOptions;
  onCompletionRequest?: (r: NativeCompletionRequest) => void;
  onCompletionsChange?: (e: NativeCompletions) => void;
  onSnippetChange?: (e: NativeSnippet) => void;
}

export interface CodeEditorViewMethods extends HybridViewMethods {
  getText(): string;
  getLength(): number;
  getLineCount(): number;
  getLine(index: number): string;
  getRevision(): number;
  getSelection(): NativeSelection;
  getTextInRange(start: number, end: number): string;
  offsetToPosition(offset: number): NativePosition;
  positionToOffset(line: number, column: number): number;
  getCursorRect(): NativeRect | undefined;
  getGapRect(line: number): NativeRect | undefined;
  getVisibleLines(): NativeVisibleLines;
  isFocused(): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
  setText(text: string, keepHistory: boolean): Promise<void>;
  setSelection(anchor: number, head: number): Promise<void>;
  selectAll(): Promise<void>;
  scrollToLine(line: number, animated: boolean): Promise<void>;
  revealSelection(): Promise<void>;
  insertText(text: string): Promise<void>;
  replaceRange(start: number, end: number, text: string): Promise<void>;
  undo(): Promise<void>;
  redo(): Promise<void>;
  indent(): Promise<void>;
  outdent(): Promise<void>;
  cut(): Promise<void>;
  copy(): Promise<void>;
  paste(): Promise<void>;
  focus(): Promise<void>;
  blur(): Promise<void>;
  setSearch(query: NativeSearchQuery): Promise<NativeSearchResult>;
  findNext(): Promise<NativeSearchHit>;
  findPrevious(): Promise<NativeSearchHit>;
  replaceCurrent(text: string): Promise<boolean>;
  replaceAll(text: string): Promise<number>;
  clearSearch(): Promise<void>;
  moveCaret(direction: NativeCaretDirection, select: boolean): Promise<void>;
  typeText(text: string): Promise<void>;
  deleteBackward(): Promise<void>;
  deleteForward(): Promise<void>;
  // items is what cp_completion_answer reads, as 32-bit ints. The buffer belongs to JavaScript, so copy it before leaving its thread.
  answerCompletions(id: number, items: ArrayBuffer, text: string, incomplete: boolean): void;
  showCompletions(): Promise<void>;
  hideCompletions(): Promise<void>;
  selectCompletion(index: number): Promise<void>;
  // The row at index as last sent, or the highlighted one for -1. False when nothing was accepted.
  acceptCompletion(index: number): Promise<boolean>;
  // As Tab and Shift+Tab do. False without a snippet.
  nextSnippetStop(): Promise<boolean>;
  previousSnippetStop(): Promise<boolean>;
}

export type CodeEditorView = HybridView<CodeEditorViewProps, CodeEditorViewMethods>;

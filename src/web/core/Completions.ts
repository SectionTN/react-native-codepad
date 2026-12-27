import { COMPLETION_KINDS } from '../../completions';
import type { CompletionKind } from '../../types';
import type { Span } from '../input/units';
import type { EditorCore, Position } from './EditorCore';
import { type CoreModule, clampInt, type Heap, heapOf } from './module';

export type CompletionConfig = {
  enabled: boolean;
  // Names in the file and the language's words.
  builtIn: boolean;
  // The app answers requests.
  provider: boolean;
  // The characters that ask the provider right away.
  triggerCharacters: string;
  minLength: number;
};

// What the keyboard and the screen look like at a sync, as bits.
export const CompletionFlags = {
  // A keyboard or typeText made the edits since the last sync.
  Typed: 1,
  OnScreen: 2,
  // The keyboard composes text that is no word of the code.
  Suspended: 4,
  // A list opened now is drawn as a strip.
  Strip: 8,
} as const;

// The list as the core has it. While open is false only loading, version and the request say something.
export type CompletionState = {
  open: boolean;
  byHand: boolean;
  loading: boolean;
  strip: boolean;
  count: number;
  // -1 without a highlight.
  selected: number;
  start: number;
  end: number;
  // Moves whenever something to draw changes.
  version: number;
  // The provider request to send, 0 for none.
  request: number;
  // Milliseconds to wait before asking for the request.
  requestDelay: number;
};

export type CompletionKey = 'up' | 'down' | 'pageUp' | 'pageDown' | 'tab' | 'enter' | 'escape';
// pass: the key does what it does without a list. accept: end the keyboard's word, then accept.
export type CompletionKeyResult = 'pass' | 'handled' | 'accept';
export type CompletionSource = 'provider' | 'name' | 'word';
export type CompletionRow = {
  id: number;
  source: CompletionSource;
  kind: CompletionKind;
  // Its place in the provider's answer, -1 for another source.
  index: number;
  label: string;
  detail: string;
  // The offsets in label that the typed letters matched.
  matched: number[];
};

export type CompletionRequest = {
  id: number;
  // The part of the word in front of the caret, while range is the whole word.
  word: string;
  range: Span;
  position: Position;
  inside: 'code' | 'string' | 'comment' | 'text';
  reason: 'typing' | 'character' | 'manual';
  revision: number;
  // The language at the caret, null without one.
  languageId: string | null;
};

// The side of the caret's line the popup is on.
export type CompletionSide = 'unplaced' | 'below' | 'above';

// What the popup goes around and into, in CSS pixels of the window with their fractions.
export type CompletionSpace = {
  // The left edge of the word, in right-to-left text too.
  wordX: number;
  // The line is all the rows the word is on when it wraps.
  lineTop: number;
  lineBottom: number;
  // The free area: inside the safe area, above the keyboard and its offset.
  left: number;
  top: number;
  right: number;
  bottom: number;
  // Whole pixels of the screen, so that the last row is not cut.
  rowHeight: number;
  // What the rows want, held to 180 to 420 and to the free width less 16.
  width: number;
  // From the popup's left edge to a label, the same while the list is open.
  labelInset: number;
  rows: number;
  // The side of the last box while the list is open.
  side?: CompletionSide;
  // The width of the last box while the list is open.
  lastWidth?: number;
};

// Where the popup goes, in CSS pixels of the window: 4 from the line and 8 inside the free area, less where a row fits only so.
export type CompletionBox = {
  x: number;
  y: number;
  // Of the rows, so a border goes outside.
  width: number;
  // 0 for a list with rows means no room, for a view that has its size, and the list has to close.
  height: number;
  side: CompletionSide;
  // The visible rows.
  rows: number;
};

const SIDES: CompletionSide[] = ['unplaced', 'below', 'above'];
const KEYS: CompletionKey[] = ['up', 'down', 'pageUp', 'pageDown', 'tab', 'enter', 'escape'];
const KEY_RESULTS: CompletionKeyResult[] = ['pass', 'handled', 'accept'];
const SOURCES: CompletionSource[] = ['provider', 'name', 'word'];
const INSIDE: CompletionRequest['inside'][] = ['code', 'string', 'comment', 'text'];
const REASONS: CompletionRequest['reason'][] = ['typing', 'character', 'manual'];

// The ints of cp_completion_state, of a row before its matched offsets, and of a request with its language.
const STATE_INTS = 11;
const ROW_INTS = 7;
const REQUEST_INTS = 8;
// The bytes of the lengths in cp_completion_box_in and in cp_completion_box, which their ints follow. See host.cpp.
const SPACE_LENGTHS = 11 * 8;
const BOX_LENGTHS = 4 * 8;

// Not rounded. To draw it, round the edge at the line to pixels and count the rows from there.
export function fitCompletionBox(m: CoreModule, space: CompletionSpace): CompletionBox {
  const heap = heapOf(m);
  const ptr = heap.ints32(SPACE_LENGTHS / 4 + 2);
  const out = heap.output(BOX_LENGTHS + 8);
  m.HEAPF64.set(
    [
      space.wordX,
      space.lineTop,
      space.lineBottom,
      space.left,
      space.top,
      space.right,
      space.bottom,
      space.rowHeight,
      space.width,
      space.labelInset,
      space.lastWidth ?? 0,
    ],
    ptr >> 3,
  );
  const side = SIDES.indexOf(space.side ?? 'unplaced');
  m.HEAP32.set([clampInt(space.rows), side], (ptr + SPACE_LENGTHS) >> 2);
  m._cp_completion_fit_box(ptr, out);
  const at = out >> 3;
  const counts = (out + BOX_LENGTHS) >> 2;
  return {
    x: m.HEAPF64[at] as number,
    y: m.HEAPF64[at + 1] as number,
    width: m.HEAPF64[at + 2] as number,
    height: m.HEAPF64[at + 3] as number,
    side: SIDES[m.HEAP32[counts] as number] as CompletionSide,
    rows: m.HEAP32[counts + 1] as number,
  };
}

// The suggestions for the word at the caret of one editor, kept in the core.
export class Completions {
  private readonly m: CoreModule;
  private readonly heap: Heap;

  constructor(private readonly core: EditorCore) {
    this.m = core.m;
    this.heap = heapOf(core.m);
  }

  configure(config: CompletionConfig): void {
    const ptr = this.heap.ints32(4);
    const signs = this.heap.units(config.triggerCharacters);
    this.m.HEAP32.set(
      [
        config.enabled ? 1 : 0,
        config.builtIn ? 1 : 0,
        config.provider ? 1 : 0,
        clampInt(config.minLength),
      ],
      ptr >> 2,
    );
    this.m._cp_completion_configure(this.core.handle, ptr, signs, config.triggerCharacters.length);
  }

  // Once after each batch of edits, selection moves, and each snapshot, and after a call below that changes the list.
  sync(snapshot: number, flags: number): CompletionState {
    const out = this.heap.output(STATE_INTS * 4);
    this.m._cp_completion_sync(this.core.handle, snapshot, flags, out);
    return this.state(out);
  }

  // Opens the list at the caret, on an empty word too.
  show(snapshot: number, flags: number): CompletionState {
    const out = this.heap.output(STATE_INTS * 4);
    this.m._cp_completion_show(this.core.handle, snapshot, flags, out);
    return this.state(out);
  }

  // Closed until the next word.
  hide(): void {
    this.m._cp_completion_hide(this.core.handle);
  }

  // -1 for no highlight.
  select(index: number): void {
    this.m._cp_completion_select(this.core.handle, clampInt(index));
  }

  key(key: CompletionKey, flags: number): CompletionKeyResult {
    const result = this.m._cp_completion_key(this.core.handle, KEYS.indexOf(key), flags);
    return KEY_RESULTS[result] as CompletionKeyResult;
  }

  // id is a row's id, -1 for the highlighted row, or the first one without a highlight.
  accept(id = -1): boolean {
    return this.m._cp_completion_accept(this.core.handle, clampInt(id)) !== 0;
  }

  rows(first: number, count: number): CompletionRow[] {
    const ed = this.core.handle;
    const from = clampInt(first);
    const wanted = clampInt(count);
    const probe = this.heap.output(4);
    const size = this.m._cp_completion_rows(ed, from, wanted, 0, 0, 0, 0, probe) >>> 0;
    if (size === 0) return [];
    const units = this.heap.readInts(probe, 1)[0] as number;
    // One region: how many units there are, the ints, then the texts.
    const length = this.heap.output(4 + size * 4 + units * 2);
    const out = length + 4;
    let text = out + size * 4;
    this.m._cp_completion_rows(ed, from, wanted, out, size, text, units, length);
    const ints = this.heap.readInts(out, size);
    const take = (n: number): string => {
      const s = this.heap.readUnits(text, n);
      text += n * 2;
      return s;
    };
    const rows: CompletionRow[] = [];
    for (let at = 0; at < size; ) {
      const matched = at + ROW_INTS;
      const end = matched + (ints[at + 6] as number);
      rows.push({
        id: ints[at] as number,
        source: SOURCES[ints[at + 1] as number] as CompletionSource,
        kind: COMPLETION_KINDS[ints[at + 2] as number] as CompletionKind,
        index: ints[at + 3] as number,
        label: take(ints[at + 4] as number),
        detail: take(ints[at + 5] as number),
        matched: Array.from(ints.subarray(matched, end)),
      });
      at = end;
    }
    return rows;
  }

  // What to ask the provider, or null when nobody waits for id any more. The answer's ranges belong to the text now.
  request(id: number): CompletionRequest | null {
    const out = this.heap.output(REQUEST_INTS * 4);
    const wanted = this.m._cp_completion_request(this.core.handle, clampInt(id), out, out + 28);
    if (wanted === 0) return null;
    const raw = this.heap.readInts(out, REQUEST_INTS);
    const range = { start: raw[0] as number, end: raw[1] as number };
    const position = { line: raw[2] as number, column: raw[3] as number };
    const caret = this.core.positionToOffset(position.line, position.column);
    const language = raw[7] as number;
    return {
      id,
      word: this.core.text(range.start, caret),
      range,
      position,
      inside: INSIDE[raw[4] as number] as CompletionRequest['inside'],
      reason: REASONS[raw[5] as number] as CompletionRequest['reason'],
      revision: raw[6] as number,
      languageId: language === 0 ? null : this.m.UTF8ToString(this.m._cp_language_id(language)),
    };
  }

  // As cp_completion_answer takes them. False when nobody waits for id, they are malformed or the editor is closed.
  answer(id: number, items: ArrayLike<number>, text: string, incomplete: boolean): boolean {
    if (!this.core.isOpen) return false;
    const ptr = this.heap.ints32(items.length);
    const units = this.heap.units(text);
    this.m.HEAP32.set(items, ptr >> 2);
    return (
      this.m._cp_completion_answer(
        this.core.handle,
        clampInt(id),
        ptr,
        items.length,
        units,
        text.length,
        incomplete ? 1 : 0,
      ) !== 0
    );
  }

  private state(out: number): CompletionState {
    const raw = this.heap.readInts(out, STATE_INTS);
    return {
      open: raw[0] !== 0,
      byHand: raw[1] !== 0,
      loading: raw[2] !== 0,
      strip: raw[3] !== 0,
      count: raw[4] as number,
      selected: raw[5] as number,
      start: raw[6] as number,
      end: raw[7] as number,
      version: raw[8] as number,
      request: raw[9] as number,
      requestDelay: raw[10] as number,
    };
  }
}

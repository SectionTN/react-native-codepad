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
  word: string;
  range: Span;
  position: Position;
  inside: 'code' | 'string' | 'comment' | 'text';
  reason: 'typing' | 'character' | 'manual';
  revision: number;
  // The language at the caret, null without one.
  languageId: string | null;
};

const KEYS: CompletionKey[] = ['up', 'down', 'pageUp', 'pageDown', 'tab', 'enter', 'escape'];
const KEY_RESULTS: CompletionKeyResult[] = ['pass', 'handled', 'accept'];
const SOURCES: CompletionSource[] = ['provider', 'name', 'word'];
const KINDS: CompletionKind[] = [
  'function',
  'method',
  'variable',
  'constant',
  'property',
  'class',
  'type',
  'module',
  'keyword',
  'snippet',
  'text',
];
const INSIDE: CompletionRequest['inside'][] = ['code', 'string', 'comment', 'text'];
const REASONS: CompletionRequest['reason'][] = ['typing', 'character', 'manual'];

// The ints of cp_completion_state, of a row before its matched offsets, and of a request with its language.
const STATE_INTS = 11;
const ROW_INTS = 7;
const REQUEST_INTS = 8;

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
        kind: KINDS[ints[at + 2] as number] as CompletionKind,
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
    const language = raw[7] as number;
    return {
      id,
      word: this.core.text(range.start, range.end),
      range,
      position: { line: raw[2] as number, column: raw[3] as number },
      inside: INSIDE[raw[4] as number] as CompletionRequest['inside'],
      reason: REASONS[raw[5] as number] as CompletionRequest['reason'],
      revision: raw[6] as number,
      languageId: language === 0 ? null : this.m.UTF8ToString(this.m._cp_language_id(language)),
    };
  }

  // As cp_completion_answer takes them. False when nobody waits for id, they are malformed or the editor is closed.
  answer(id: number, items: number[], text: string, incomplete: boolean): boolean {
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

/// <reference lib="dom" />
import { type PackedAnswer, SENT_ROWS } from '../completions';
import type {
  NativeCompletionOptions,
  NativeCompletionRequest,
  NativeCompletionRow,
  NativeCompletions,
} from '../specs/CodeEditorView.nitro';
import type { Rect } from '../types';
import {
  CompletionFlags,
  type CompletionKey,
  type CompletionKeyResult,
  type CompletionState,
} from './core/Completions';
import type { EditorCore } from './core/EditorCore';
import { isAppleTouch, screenKeyboardUp } from './input/keyboardInset';

const NOWHERE: Rect = { x: 0, y: 0, width: 0, height: 0 };
// The browser's boxes come in fractions, so a page scroll can change the last digits of a place that did not move.
const STILL = 0.1;
// Letters, marks and digits of every script and the underscore, as is_name_unit of the core.
const NAME = /^[\p{L}\p{M}\p{Nd}_]*$/u;

export type CompletionHooks = {
  // The text the keyboard composes now, null without a composition.
  composing(): string | null;
  // Takes a request to the app's provider. An id of 0 means that nobody waits for the last one any more.
  request(request: NativeCompletionRequest): void;
  // The listener for the list, undefined without one.
  changed(): ((list: NativeCompletions) => void) | undefined;
  // Where an offset is in the frame just drawn, as getCursorRect gives the caret. Null when its line is not drawn.
  rectAt(offset: number): Rect | null;
  // Asks for a frame, which calls report.
  wake(): void;
};

function still(a: Rect, b: Rect): boolean {
  const near = (p: number, q: number) => Math.abs(p - q) < STILL;
  return near(a.x, b.x) && near(a.y, b.y) && near(a.width, b.width) && near(a.height, b.height);
}

// Keeps the core's suggestion list in step with the input and tells the app about it.
export class CompletionController {
  private enabled = false;
  private state: CompletionState | null = null;
  // The request that waits for its delay, and the one the app works on.
  private waiting = 0;
  private asked = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private sentVersion = 0;
  // True while the last event showed an open list.
  private told = false;
  // The ids of the rows in the last event, by which an app's index finds its row in a list that moved on.
  private sent: number[] = [];
  private rows: NativeCompletionRow[] = [];
  private rect = NOWHERE;
  // Whether the last text came from a keyboard on the screen, a guess until the first one.
  private onScreen = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  // Whether the last key names a physical one, which a key on a screen does not outside iOS.
  private physical = false;
  private keyHeld = false;
  // Whether the arrows of a keyboard with keys moved the highlight last, and not the app.
  private steered = false;

  constructor(
    private readonly core: EditorCore,
    private readonly hooks: CompletionHooks,
  ) {}

  get open(): boolean {
    return this.state?.open ?? false;
  }

  configure(options: NativeCompletionOptions): void {
    if (!options.enabled && !this.enabled) return;
    this.enabled = options.enabled;
    this.core.completions.configure(options);
    this.sync();
  }

  keyDown(e: { code?: string }): void {
    if (!this.enabled) return;
    this.keyHeld = true;
    this.physical = !!e.code && e.code !== 'Unidentified';
    this.onScreen = !this.physical;
  }

  keyUp(): void {
    this.keyHeld = false;
  }

  // Once after each batch of edits and caret moves. typed: a keyboard made the edits, or typeText with byApp.
  afterInput(typed: boolean, byApp = false): void {
    if (!this.enabled) return;
    // A suggestion of the keyboard, a swipe or dictation comes without a key.
    if (typed && !byApp && !this.keyHeld) this.onScreen = true;
    this.sync(typed ? CompletionFlags.Typed : 0);
  }

  afterSnapshot(): void {
    if (this.enabled) this.sync();
  }

  key(key: CompletionKey): CompletionKeyResult {
    // An iPhone or iPad never tells its keyboards apart, but physical arrows prove one with keys, so Enter takes their row.
    const keys = key === 'enter' && this.steered && isAppleTouch();
    const flags = keys ? this.flags() & ~CompletionFlags.OnScreen : this.flags();
    const result = this.core.completions.key(key, flags);
    this.sync();
    // An app draws the rows it was sent, so the highlight wraps at the last of those.
    if (this.open && (this.state?.selected ?? 0) >= SENT_ROWS)
      this.highlight(key === 'down' ? 0 : SENT_ROWS - 1);
    if (result === 'handled') this.steered = this.physical;
    return result;
  }

  show(): void {
    if (!this.enabled) return;
    this.took(this.core.completions.show(this.core.snapshot, this.flags()));
  }

  hide(): void {
    if (!this.enabled) return;
    this.core.completions.hide();
    this.sync();
  }

  // index is a row of the last event, -1 for no highlight.
  select(index: number): void {
    if (!this.open) return;
    this.steered = false;
    const id = this.sent[index];
    const now = this.core.completions.rows(0, SENT_ROWS).findIndex((row) => row.id === id);
    if (now >= 0 || index === -1) this.highlight(now);
  }

  // Inside an edit of the view, which syncs after it. index as in select, -1 for the highlighted row or the first.
  accept(index: number): boolean {
    if (!this.open) return false;
    const id = index === -1 ? -1 : this.sent[index];
    return id !== undefined && this.core.completions.accept(id);
  }

  answer(id: number, { items, text, incomplete }: PackedAnswer): void {
    if (!this.enabled) return;
    if (id === this.asked) this.asked = 0;
    this.core.completions.answer(id, items, text, incomplete);
    this.sync();
  }

  // Once per frame, after the draw, so a listener finds the caret where it is on the screen.
  report(): void {
    const { state } = this;
    const same = state?.version === this.sentVersion;
    if (!state || (same && !state.open)) return;
    const listener = this.hooks.changed();
    if (!listener) return;
    const found = state.open ? (this.hooks.rectAt(state.start) ?? this.rect) : NOWHERE;
    // The place sent last, so a letter that comes with a fraction of a pixel does not move the list.
    const rect = still(found, this.rect) ? this.rect : found;
    if (same && rect === this.rect) return;
    this.sentVersion = state.version;
    if (!state.open && !this.told) return;
    this.told = state.open;
    this.rect = rect;
    if (!same) {
      const rows = state.open ? this.core.completions.rows(0, SENT_ROWS) : [];
      this.sent = rows.map((row) => row.id);
      this.rows = rows.map(({ index, label, kind }) => ({ index, label, kind }));
    }
    listener({
      open: state.open,
      rows: this.rows,
      total: state.count,
      selected: state.selected,
      start: state.start,
      end: state.end,
      rect,
      loading: state.loading,
    });
  }

  // Before the core closes. An app that shows the list next to the editor hears that it is gone.
  close(): void {
    if (this.enabled) {
      this.core.completions.hide();
      this.sync();
    }
    // Also after it was turned off, when no frame came since to say so.
    this.report();
    this.enabled = false;
    this.forget();
  }

  private highlight(index: number): void {
    this.core.completions.select(index);
    this.sync();
  }

  private flags(): number {
    const onScreen = this.onScreen || screenKeyboardUp();
    const composing = this.hooks.composing();
    // Android composes plain words too. Keys, iPhones and iPads compose only what is not finished.
    const suspended =
      composing !== null && (this.physical || isAppleTouch() || !NAME.test(composing));
    return (onScreen ? CompletionFlags.OnScreen : 0) | (suspended ? CompletionFlags.Suspended : 0);
  }

  private sync(flags = 0): void {
    this.took(this.core.completions.sync(this.core.snapshot, this.flags() | flags));
  }

  private took(state: CompletionState): void {
    this.state = state;
    if (state.version !== this.sentVersion && this.hooks.changed()) this.hooks.wake();
    const { request } = state;
    if (request === (this.asked || this.waiting)) return;
    const given = this.asked;
    this.forget();
    if (request !== 0) {
      this.waiting = request;
      this.timer = setTimeout(() => this.ask(request), state.requestDelay);
    }
    // Last, since a listener of the app's signal can edit the text, which comes back here.
    if (given !== 0) this.hooks.request(NOBODY_WAITS);
  }

  // The request at hand is over. A timer left running would read the core of the next editor at the same address.
  private forget(): void {
    clearTimeout(this.timer);
    this.waiting = 0;
    this.asked = 0;
  }

  private ask(id: number): void {
    this.waiting = 0;
    if (!this.enabled) return;
    const request = this.core.completions.request(id);
    if (!request) return;
    this.asked = id;
    const { word, range, position, inside, reason, revision, languageId } = request;
    const caret = this.core.selection.head;
    this.hooks.request({
      id,
      word,
      start: range.start,
      end: range.end,
      line: position.line,
      column: position.column,
      textBefore: this.core.text(caret - position.column, caret),
      language: languageId ?? '',
      inside,
      reason,
      revision,
    });
  }
}

const NOBODY_WAITS: NativeCompletionRequest = {
  id: 0,
  word: '',
  start: 0,
  end: 0,
  line: 0,
  column: 0,
  textBefore: '',
  language: '',
  inside: 'code',
  reason: 'typing',
  revision: 0,
};

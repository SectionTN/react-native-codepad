import type { Span } from '../input/units';
import type { EditorCore } from './EditorCore';
import { heapOf } from './module';

// Where the stops of an accepted suggestion stand. While active is false only version says something.
export type SnippetState = {
  active: boolean;
  hasPrevious: boolean;
  // The next move forward ends the snippet.
  nextIsLast: boolean;
  // The current stop.
  range: Span;
  // Moves whenever something to draw changes.
  version: number;
};

export type SnippetStop = {
  range: Span;
  current: boolean;
  // Follows the current one.
  copy: boolean;
  // The caret goes there at the end.
  last: boolean;
};

// The ints of cp_snippet and of a stop in cp_snippet_ranges.
const STATE_INTS = 6;
const STOP_INTS = 3;
// CP_SNIPPET_*.
const CURRENT = 1;
const COPY = 2;
const LAST = 4;

// The stops of an accepted suggestion in one editor, kept in the core.
export class Snippets {
  constructor(private readonly core: EditorCore) {}

  get state(): SnippetState {
    const heap = heapOf(this.core.m);
    const out = heap.output(STATE_INTS * 4);
    this.core.m._cp_snippet_state(this.core.handle, out);
    const raw = heap.readInts(out, STATE_INTS);
    return {
      active: raw[0] !== 0,
      hasPrevious: raw[1] !== 0,
      nextIsLast: raw[2] !== 0,
      range: { start: raw[3] as number, end: raw[4] as number },
      version: raw[5] as number,
    };
  }

  // Every stop in the order of the text, one that holds others before them.
  get stops(): SnippetStop[] {
    const heap = heapOf(this.core.m);
    const count = this.core.m._cp_snippet_ranges(this.core.handle, 0, 0) >>> 0;
    if (count === 0) return [];
    const out = heap.output(count * 4);
    this.core.m._cp_snippet_ranges(this.core.handle, out, count);
    const raw = heap.readInts(out, count);
    const stops: SnippetStop[] = [];
    for (let at = 0; at < count; at += STOP_INTS) {
      const flags = raw[at + 2] as number;
      stops.push({
        range: { start: raw[at] as number, end: raw[at + 1] as number },
        current: (flags & CURRENT) !== 0,
        copy: (flags & COPY) !== 0,
        last: (flags & LAST) !== 0,
      });
    }
    return stops;
  }

  // Tab moves forward, Shift+Tab back, once the list passed on the key and the keyboard's word is ended. False when the
  // key does what it does without a snippet.
  move(forward: boolean): boolean {
    return this.core.m._cp_snippet_move(this.core.handle, forward ? 1 : 0) !== 0;
  }

  // The text and the selection stay.
  end(): void {
    this.core.m._cp_snippet_end(this.core.handle);
  }
}

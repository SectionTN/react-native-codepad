import type { CompletionDisplay } from '../completionStyle';
import type { SnippetEvent } from '../types';
import type { EditorCore } from './core/EditorCore';
import type { SnippetState, SnippetStop } from './core/Snippets';

const NONE: SnippetState = {
  active: false,
  hasPrevious: false,
  nextIsLast: false,
  range: { start: 0, end: 0 },
  version: 0,
};

// What the chip on the keyboard says, null for none. list: the one that is open, of which a strip takes the chip's place.
export function snippetChip(
  { active, nextIsLast }: Pick<SnippetState, 'active' | 'nextIsLast'>,
  display: CompletionDisplay,
  docked: boolean,
  list: 'popup' | 'strip' | null,
): 'next' | 'done' | null {
  if (!active || display === 'none' || !docked || list === 'strip') return null;
  return nextIsLast ? 'done' : 'next';
}

function same(a: SnippetEvent | null, b: SnippetEvent | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.range.start === b.range.start &&
    a.range.end === b.range.end &&
    a.hasPrevious === b.hasPrevious &&
    a.last === b.last
  );
}

// What the view knows of the placeholders of an accepted suggestion, and the app's event for them.
export class SnippetController {
  private state = NONE;
  private sent: SnippetEvent | null = null;
  private drawn: { version: number; stops: SnippetStop[] } = { version: -1, stops: [] };

  constructor(
    private readonly core: EditorCore,
    // The listener for the event, undefined without one.
    private readonly changed: () => ((snippet: SnippetEvent | null) => void) | undefined,
  ) {}

  get current(): SnippetState {
    return this.state;
  }

  get active(): boolean {
    return this.state.active;
  }

  // Read once for each change.
  get stops(): SnippetStop[] {
    const { version, active } = this.state;
    if (!active) return [];
    if (this.drawn.version !== version) this.drawn = { version, stops: this.core.snippets.stops };
    return this.drawn.stops;
  }

  // After each batch of edits and caret moves. accepted: an item went in, and only that starts a snippet.
  sync(accepted = false): void {
    if (accepted || this.active) this.state = this.core.snippets.state;
  }

  // Once per frame, after the draw.
  report(): void {
    if (!this.active && !this.sent) return;
    const listener = this.changed();
    if (!listener) return;
    const { range, hasPrevious, nextIsLast: last } = this.state;
    const now = this.active ? { range, hasPrevious, last } : null;
    if (same(now, this.sent)) return;
    this.sent = now;
    listener(now);
  }

  // Before the core closes. An app that draws a bar hears that the snippet is gone.
  close(): void {
    this.state = NONE;
    this.report();
  }
}

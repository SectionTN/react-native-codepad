/// <reference lib="dom" />
import type { CompletionRow } from './core/Completions';
import { div, put } from './dom';
import { type SuggestionLook, SuggestionRow } from './SuggestionRow';
import { type SuggestionStyle, SYSTEM_FONT } from './suggestionStyle';

// What a panel draws in one frame.
export type SuggestionFrame = {
  count: number;
  // -1 without a highlight.
  selected: number;
  // The text of the one row a list opened by hand has while there is nothing to take, null with items.
  message: string | null;
  // The first rows, which give the size.
  head: CompletionRow[];
  rows(first: number, count: number): CompletionRow[];
  look: SuggestionLook;
  // Something of the list is not as in the last frame.
  changed: boolean;
  // The items are others, so the list goes back to its start.
  fresh: boolean;
  // The highlight moved by other means than the mouse, so its row has to be in view.
  follow: boolean;
};

// The rows drawn beyond each end of those in view, so that a scroll finds them there.
export const SPARE_ROWS = 4;

// What the popup and the strip share: a scroller in which only the rows in view, and a few more, exist.
export abstract class SuggestionPanel {
  abstract readonly el: HTMLElement;
  protected readonly scroller: HTMLDivElement;
  protected readonly content = div('position:relative;');
  protected style: SuggestionStyle | null = null;
  // The scroll as last read or written, so that a draw lays out nothing to know it.
  protected at = 0;
  private readonly made = new Map<number, SuggestionRow>();
  // The row a pointer went down on.
  private held: SuggestionRow | null = null;
  // The item that looks pressed, -1 for none.
  private pressed = -1;
  private readonly message = div(
    'position:absolute;top:0;display:none;align-items:center;white-space:nowrap;',
  );

  // name: the id of the listbox, and of a row with its index behind it.
  constructor(
    private readonly name: string,
    private readonly chips: boolean,
    css: string,
  ) {
    this.scroller = div(`${css}overscroll-behavior:contain;`);
    this.scroller.dataset.scroller = '';
    // A scroller is a stop of the Tab key in some browsers.
    this.scroller.tabIndex = -1;
    this.content.id = name;
    this.message.dataset.message = '';
    this.content.append(this.message);
    this.scroller.append(this.content);
  }

  // A list opens with the sizes it keeps. Rows made in others go.
  protected begin(style: SuggestionStyle): void {
    if (JSON.stringify(style) !== JSON.stringify(this.style)) this.clear();
    this.style = style;
    this.pressed = -1;
    put(this.message, 'font', `${style.smallSize}px ${SYSTEM_FONT}`);
    this.scrollTo(0);
  }

  // The item a pointer goes down on, -1 beside them. A click needs the element it began on, so that one stays.
  hold(target: EventTarget | null): number {
    this.release();
    this.held = this.made.get(this.indexOf(target)) ?? null;
    return this.held?.id ?? -1;
  }

  // Shows the item with this id as pressed, and no other one.
  showPress(id: number): void {
    this.pressed = id;
    for (const row of this.made.values()) row.press(row.id === id);
  }

  // The press is over, so a row that only waited for its end goes.
  release(): void {
    this.showPress(-1);
    const { held } = this;
    this.held = null;
    if (held && ![...this.made.values()].includes(held)) held.el.remove();
  }

  // The item under an event's target, -1 beside them.
  idOf(target: EventTarget | null): number {
    return this.made.get(this.indexOf(target))?.id ?? -1;
  }

  indexOf(target: EventTarget | null): number {
    const row = target instanceof Element ? target.closest<HTMLElement>('[data-suggestion]') : null;
    return row ? Number(row.dataset.suggestion) : -1;
  }

  // The element's id of the row at index, null while it is not drawn.
  nameOf(index: number): string | null {
    return this.made.has(index) ? `${this.name}-${index}` : null;
  }

  // Reads the scroll after its event. True when a person made it.
  scrolled(): boolean {
    const now = this.chips ? this.scroller.scrollLeft : this.scroller.scrollTop;
    const own = Math.abs(now - this.at) < 1;
    this.at = now;
    return !own;
  }

  protected scrollTo(at: number): void {
    if (at === this.at) return;
    this.at = at;
    if (this.chips) this.scroller.scrollLeft = at;
    else this.scroller.scrollTop = at;
  }

  // Fades the rows at an edge behind which more of them follow.
  protected fade(start: boolean, end: boolean, length: number): void {
    const mask =
      start || end
        ? `linear-gradient(to ${this.chips ? 'right' : 'bottom'}, ${start ? 'transparent' : '#000'}, ` +
          `#000 ${length}px, #000 calc(100% - ${length}px), ${end ? 'transparent' : '#000'})`
        : 'none';
    put(this.scroller, '-webkit-mask-image', mask);
    put(this.scroller, 'mask-image', mask);
  }

  // The listbox with its name, or the message in its place, which is no list.
  protected describe(frame: SuggestionFrame, listName: string, left: number, height: number): void {
    const { content, message } = this;
    if (frame.message === null) {
      if (content.getAttribute('role') !== 'listbox') content.setAttribute('role', 'listbox');
      if (content.getAttribute('aria-label') !== listName)
        content.setAttribute('aria-label', listName);
    } else {
      content.removeAttribute('role');
      content.removeAttribute('aria-label');
      put(message, 'left', `${left}px`);
      put(message, 'height', `${height}px`);
      put(message, 'color', frame.look.colors.detail);
    }
    put(message, 'text', frame.message ?? '');
    put(message, 'display', frame.message === null ? 'none' : 'flex');
  }

  // Draws the rows from first to last and the spare ones, each put in its place by place.
  protected draw(
    first: number,
    last: number,
    frame: SuggestionFrame,
    place: (el: HTMLElement, index: number) => void,
  ): void {
    const { made, content } = this;
    const from = Math.max(0, first - SPARE_ROWS);
    const to = Math.min(frame.count - 1, last + SPARE_ROWS);
    const free: SuggestionRow[] = [];
    for (const [index, row] of made) {
      if (index >= from && index <= to) continue;
      made.delete(index);
      if (row === this.held) {
        row.retire();
        continue;
      }
      row.el.remove();
      free.push(row);
    }
    const missing = made.size < to - from + 1;
    if (!missing && !frame.changed) return;
    // In the order of the list, as a screen reader walks through them.
    let before: Element = content.firstElementChild as Element;
    frame.rows(from, to - from + 1).forEach((item, i) => {
      const index = from + i;
      let row = made.get(index);
      const known = row !== undefined;
      if (!row) {
        row = free.pop() ?? new SuggestionRow(this.style as SuggestionStyle, this.chips);
        made.set(index, row);
        before.after(row.el);
      }
      before = row.el;
      place(row.el, index);
      if (known && !frame.changed) return;
      const { count, selected, look } = frame;
      row.show(
        item,
        { index, count, selected: index === selected, pressed: item.id === this.pressed },
        look,
        `${this.name}-${index}`,
      );
    });
  }

  protected clear(): void {
    this.release();
    for (const { el } of this.made.values()) el.remove();
    this.made.clear();
  }
}

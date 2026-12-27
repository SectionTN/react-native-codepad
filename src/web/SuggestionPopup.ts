/// <reference lib="dom" />
import { type CompletionBox, fitCompletionBox } from './core/Completions';
import type { CoreModule } from './core/module';
import { div, put } from './dom';
import type { Box } from './input/PointerHost';
import { type SuggestionFrame, SuggestionPanel } from './SuggestionPanel';
import { lessMotion, Motion } from './suggestionMotion';
import { labelWidth, type SuggestionStyle, smallWidth, toPixels } from './suggestionStyle';

// The word a list belongs to in client coordinates: its left edge, and all the rows it is on. line: what draws it.
export type WordBox = { left: number; top: number; bottom: number; line: HTMLElement };

const OPEN_MS = 120;
const CLOSE_MS = 80;
const GLIDE_MS = 90;
// The edge around the rows, outside the box the core gives.
const BORDER = 1;
// From the popup's edge to the badge, from the badge to the label, and behind the text.
const PADDING_LEFT = 6;
const BADGE_GAP = 8;
const PADDING_RIGHT = 10;
const DETAIL_GAP = 16;

// The list at the word: rows with a highlight, below or above its line.
export class SuggestionPopup extends SuggestionPanel {
  // The edge is part of its size.
  readonly el = div(
    `position:fixed;overflow:hidden;border:${BORDER}px solid;border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,0.27);`,
  );
  private readonly highlight = div(
    'position:absolute;left:0;top:0;width:100%;display:none;forced-color-adjust:none;',
  );
  private readonly motion = new Motion(this.el);
  // The box of the last frame while the list is open.
  private box: CompletionBox | null = null;
  private width = 0;
  private enters = false;
  private highlighted = -1;
  private count = 0;
  // The room a scrollbar takes from the rows, 0 where it lies on top of them, -1 until it is read.
  private scrollbar = -1;

  constructor(
    private readonly m: CoreModule,
    name: string,
  ) {
    super(name, false, 'width:100%;height:100%;overflow:hidden auto;scrollbar-width:thin;');
    this.highlight.dataset.highlight = '';
    this.highlight.setAttribute('aria-hidden', 'true');
    this.content.prepend(this.highlight);
    this.el.append(this.scroller);
  }

  // The rows that show, by which Page Up and Page Down move.
  get rows(): number {
    return this.box?.rows ?? 0;
  }

  // enters: with the motion of a list that was not there.
  open(style: SuggestionStyle, enters: boolean): void {
    this.enters = enters;
    this.box = null;
    this.highlighted = -1;
    this.begin(style);
    put(this.highlight, 'height', `${style.rowHeight}px`);
    if (this.scrollbar < 0) this.scrollbar = this.scrollbarWidth();
  }

  // False when no row fits, so the list has to close.
  show(frame: SuggestionFrame, word: WordBox, free: Box, listName: string): boolean {
    const { rowHeight, badge } = this.style as SuggestionStyle;
    const labelInset = PADDING_LEFT + badge + BADGE_GAP;
    const rows = frame.message === null ? frame.count : 1;
    if (frame.changed || !this.box) this.width = this.widthOf(frame, labelInset);
    const boxFor = (width: number) =>
      fitCompletionBox(this.m, {
        wordX: word.left,
        lineTop: word.top,
        lineBottom: word.bottom,
        ...free,
        rowHeight,
        width,
        labelInset,
        rows,
        side: this.box?.side,
        lastWidth: this.box?.width,
      });
    let box = boxFor(this.width);
    if (box.height === 0) return false;
    if (rows > box.rows && this.scrollbar > 0) box = boxFor(this.width + this.scrollbar);
    // A window that got lower can have cut the highlighted row away.
    const lower = this.box !== null && box.height < this.box.height;
    this.box = box;
    const below = box.side === 'below';
    // The edge at the line is on a pixel, and the rows count from there.
    const top = below ? toPixels(box.y) : toPixels(box.y + box.height) - box.height;
    const { el, content, scroller } = this;
    const { colors } = frame.look;
    const left = toPixels(box.x);
    put(el, 'left', `${left - BORDER}px`);
    put(el, 'top', `${top - BORDER}px`);
    put(el, 'width', `${box.width + BORDER * 2}px`);
    put(el, 'height', `${box.height + BORDER * 2}px`);
    put(el, 'background', colors.background);
    put(el, 'border-color', colors.border);
    put(scroller, 'scrollbar-color', `${colors.detail} transparent`);
    this.describe(frame, listName, labelInset, rowHeight);
    const end = rows * rowHeight - box.height;
    put(content, 'height', `${rows * rowHeight}px`);
    put(scroller, 'touch-action', end > 0 ? 'pan-y' : 'none');

    const before = this.at;
    // Only for other items or another highlight. A person's own scroll is left alone, which in Safari goes past the ends.
    if (frame.changed || lower) {
      let at = frame.fresh ? 0 : this.at;
      if ((frame.follow || lower) && frame.selected >= 0)
        at = this.showing(at, frame.selected, box.height);
      this.scrollTo(Math.max(0, Math.min(at, end)));
    }
    this.draw(
      Math.floor(this.at / rowHeight),
      Math.ceil((this.at + box.height) / rowHeight) - 1,
      frame,
      (row, index) => put(row, 'top', `${index * rowHeight}px`),
    );
    // With room for one or two rows the highlighted one can be at an edge, which does not fade then.
    const edge = (row: number) => box.rows < 3 && Math.abs(frame.selected * rowHeight - row) < 1;
    this.fade(
      this.at >= 1 && !edge(this.at),
      this.at < end - 1 && !edge(this.at + box.height - rowHeight),
      // So that the letters of the last row can still be read.
      rowHeight / 2,
    );
    this.light(frame, this.at !== before);
    if (this.enters) this.enter(word.left - left + BORDER, below ? 0 : box.height + BORDER * 2);
    return true;
  }

  // The scroll nearest to at that shows a row with one more on each side, so that the one that fades is another.
  private showing(at: number, index: number, height: number): number {
    const { rowHeight } = this.style as SuggestionStyle;
    const more = height >= rowHeight * 2 ? rowHeight : 0;
    const row = index * rowHeight;
    const highest = Math.max(0, row - more);
    const lowest = row + rowHeight + more - height;
    // Where both do not fit, the side the highlight moves to counts.
    return index >= this.highlighted
      ? Math.max(Math.min(at, highest), lowest)
      : Math.min(Math.max(at, lowest), highest);
  }

  // Fades out as it stands, then calls done.
  close(done: () => void): void {
    this.motion.run(
      { opacity: 1, transform: 'none' },
      { opacity: 0, transform: 'none' },
      CLOSE_MS,
      done,
    );
  }

  stop(): void {
    this.motion.stop();
  }

  // The wheel stays in the list. In WebKit overscroll-behavior does not see to it where nothing can be scrolled.
  wheel(e: WheelEvent): void {
    // It zooms the page.
    if (e.ctrlKey) return;
    const rows = Math.max(this.count, 1) * (this.style?.rowHeight ?? 0);
    const end = rows - (this.box?.height ?? 0);
    const sideways = Math.abs(e.deltaX) > Math.abs(e.deltaY);
    if (sideways || (e.deltaY < 0 ? this.at <= 0 : this.at >= end - 1)) e.preventDefault();
  }

  // Grows from the word, at x and y of its own box.
  private enter(x: number, y: number): void {
    this.enters = false;
    put(this.el, 'transform-origin', `${x}px ${y}px`);
    this.motion.run(
      { opacity: 0, transform: 'scale(0.96)' },
      { opacity: 1, transform: 'none' },
      OPEN_MS,
    );
  }

  // The highlight glides to a row next to it. It jumps to one that is not, and where all rows moved.
  private light(frame: SuggestionFrame, scrolled: boolean): void {
    const { highlight, count } = this;
    const { selected } = frame;
    const highlighted = this.highlighted;
    this.highlighted = selected;
    this.count = frame.count;
    if (selected < 0) {
      put(highlight, 'display', 'none');
      return;
    }
    const wraps = count > 2 && Math.abs(selected - highlighted) === count - 1;
    const jumps = highlighted < 0 || frame.fresh || scrolled || wraps || lessMotion();
    if (selected !== highlighted || frame.fresh || scrolled)
      put(highlight, 'transition', jumps ? 'none' : `transform ${GLIDE_MS}ms ease-out`);
    const { rowHeight } = this.style as SuggestionStyle;
    put(highlight, 'transform', `translateY(${selected * rowHeight}px)`);
    put(highlight, 'background', frame.look.forced ? 'Highlight' : frame.look.colors.selected);
    put(highlight, 'display', 'block');
  }

  private widthOf(frame: SuggestionFrame, labelInset: number): number {
    const style = this.style as SuggestionStyle;
    if (frame.message !== null)
      return labelInset + smallWidth(frame.message, style) + PADDING_RIGHT;
    let widest = 0;
    for (const { label, detail } of frame.head) {
      const width =
        labelWidth(label, style) + (detail ? DETAIL_GAP + smallWidth(detail, style) : 0);
      widest = Math.max(widest, width);
    }
    return labelInset + widest + PADDING_RIGHT;
  }

  private scrollbarWidth(): number {
    put(this.el, 'width', '100px');
    put(this.scroller, 'overflow-y', 'scroll');
    const width = this.scroller.offsetWidth - this.scroller.clientWidth;
    put(this.scroller, 'overflow-y', 'auto');
    return width;
  }
}

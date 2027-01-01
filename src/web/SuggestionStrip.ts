/// <reference lib="dom" />
import type { CompletionRow } from './core/Completions';
import { div, put } from './dom';
import type { Box } from './input/PointerHost';
import { SPARE_ROWS, type SuggestionFrame, SuggestionPanel } from './SuggestionPanel';
import { CHIP_HEIGHT, SuggestionRow } from './SuggestionRow';
import { Motion } from './suggestionMotion';
import { labelWidth, type SuggestionStyle, toPixels } from './suggestionStyle';

export const STRIP_HEIGHT = 42;
const SLIDE_MS = 160;
const CHIP_TOP = 5;
const CHIP_GAP = 6;
const MIN_CHIP = 44;
// As wide as the popup gets.
const MAX_CHIP = 420;
// In front of the first chip and behind the last one, inside the safe area.
const EDGE = 10;
const FADE = 24;
// The rows laid out at a time, and the width a chip counts for until it is.
const BLOCK = 100;
const USUAL_CHIP = 100;

// The list on top of the keyboard: one row of chips that scrolls sideways.
export class SuggestionStrip extends SuggestionPanel {
  // Cuts what slides, so that the strip never shows over the app's own bar under it.
  readonly el = div(`position:fixed;overflow:hidden;height:${STRIP_HEIGHT}px;`);
  // The line on top is part of the height.
  private readonly slider = div('width:100%;height:100%;overflow:hidden;border-top:1px solid;');
  private readonly motion = new Motion(this.slider);
  // Where each chip laid out so far ends, from the first one on.
  private ends: number[] = [];
  // Where the first one starts.
  private start = EDGE;
  // How wide a chip can be.
  private most = MAX_CHIP;
  private still = false;

  constructor(name: string) {
    // Taller than the strip, which leaves a scrollbar outside.
    super(name, true, 'width:100%;height:calc(100% + 24px);overflow:auto hidden;');
    this.slider.dataset.panel = '';
    this.slider.append(this.scroller);
    this.el.append(this.slider);
  }

  // enters: with the motion of a list that was not there.
  open(style: SuggestionStyle, enters: boolean): void {
    this.keepStill(false);
    this.ends = [];
    this.begin(style);
    put(this.content, 'height', `${CHIP_HEIGHT}px`);
    put(this.content, 'top', `${CHIP_TOP - 1}px`);
    if (enters) this.motion.run({ transform: 'translateY(100%)' }, { transform: 'none' }, SLIDE_MS);
    else this.motion.stop();
  }

  // safe: what a notch takes at the left and the right, which the strip fills and its chips leave free.
  show(
    given: SuggestionFrame,
    free: Box,
    safe: { left: number; right: number },
    listName: string,
  ): void {
    const { colors } = given.look;
    const width = free.right - free.left;
    this.place(free);
    const start = EDGE + safe.left;
    const most = Math.min(MAX_CHIP, width - 2 * EDGE);
    // A phone that is turned moves the chips though the items are the same.
    const turned = start !== this.start || most !== this.most;
    this.start = start;
    this.most = most;
    const frame = turned ? { ...given, changed: true } : given;
    put(this.slider, 'background', colors.background);
    put(this.slider, 'border-color', colors.border);
    this.describe(frame, listName, this.start, CHIP_HEIGHT);
    if (frame.changed) this.ends = [];
    if (frame.fresh) this.scrollTo(0);
    this.layOut(this.at + 2 * width, 0, frame);
    const { ends } = this;
    let first = 0;
    while (first < ends.length - 1 && (ends[first] as number) <= this.at) first++;
    let end = first;
    while (end < ends.length - 1 && (ends[end] as number) < this.at + width) end++;
    // The spare ones too, which two widths of long chips do not reach.
    this.layOut(0, end + 1 + SPARE_ROWS, frame);
    const last = ends[ends.length - 1] ?? 0;
    const total = last + (frame.count - ends.length) * USUAL_CHIP + EDGE + safe.right;
    put(this.content, 'width', `${total}px`);
    put(this.scroller, 'touch-action', total > width ? 'pan-x' : 'none');
    this.draw(first, end, frame, (chip, index) => {
      const start = this.startOf(index);
      put(chip, 'left', `${start}px`);
      put(chip, 'width', `${(ends[index] as number) - start}px`);
    });
    this.fade(this.at > 0, this.at + width < total - 1, FADE);
  }

  // At the bottom of the free area. It follows the keyboard while it stays after the last match too.
  place(free: Box): void {
    put(this.el, 'left', `${free.left}px`);
    put(this.el, 'width', `${free.right - free.left}px`);
    put(this.el, 'top', `${toPixels(free.bottom) - STRIP_HEIGHT}px`);
  }

  close(done: () => void): void {
    this.motion.run({ transform: 'none' }, { transform: 'translateY(100%)' }, SLIDE_MS, done);
  }

  stop(): void {
    this.motion.stop();
  }

  // While it stays after its word it does not scroll, since only the chips in view are there.
  keepStill(on: boolean): void {
    this.still = on;
    put(this.scroller, 'overflow-x', on ? 'hidden' : 'auto');
  }

  // A wheel that turns up or down moves the chips sideways, and nothing under them.
  wheel(e: WheelEvent): void {
    if (e.ctrlKey) return;
    e.preventDefault();
    if (this.still) return;
    const by = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    this.scroller.scrollLeft += e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? by : by * 20;
  }

  private startOf(index: number): number {
    return index === 0 ? this.start : (this.ends[index - 1] as number) + CHIP_GAP;
  }

  // Lays out chips until they reach until and are count, since only their labels say how wide they are.
  private layOut(until: number, count: number, frame: SuggestionFrame): void {
    const { ends } = this;
    const style = this.style as SuggestionStyle;
    const widthOf = (row: CompletionRow) => {
      const width = labelWidth(row.label, style);
      const chip = SuggestionRow.chipWidth(row, width, frame.look, style.badge);
      return Math.max(MIN_CHIP, Math.min(chip, this.most));
    };
    const more = () => (ends[ends.length - 1] ?? 0) < until || ends.length < count;
    while (ends.length < frame.count && more()) {
      const rows = frame.rows(ends.length, BLOCK);
      if (rows.length === 0) return;
      for (const row of rows) ends.push(this.startOf(ends.length) + widthOf(row));
    }
  }
}

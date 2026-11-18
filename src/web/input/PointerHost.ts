import { requestPump } from '../pump';
import { extendUnits, type Span } from './units';

// How far a touch may move, in pixels, and still count as a tap.
const TAP_SLOP = 8;
// The largest autoscroll step, in pixels a frame.
const AUTOSCROLL_MAX = 40;

export type Box = { left: number; top: number; right: number; bottom: number };

export type PointerHooks = {
  offsetAt(x: number, y: number, clamp: boolean): number | null;
  selection(): { anchor: number; head: number };
  select(anchor: number, head: number): void;
  wordAt(offset: number): Span;
  lineUnit(offset: number): Span;
  inGap(y: number): boolean;
  focus(): void;
  stopLineScroll(): void;
  // The part of the editor the page shows, where a held drag starts to autoscroll.
  visibleBox(): Box;
  // Scrolls by the step, true when anything moved.
  autoscroll(dx: number, dy: number): boolean;
  dragEnded(): void;
};

type Drag = { unit: 'char' | 'word' | 'line'; anchor: Span; x: number; y: number };

// The mouse selects by drag, double and triple click and Shift+click. A touch or pen tap places the caret.
export class PointerHost {
  private drag: Drag | null = null;
  // The pointer of the last press, read by the mousedown that follows it.
  private pointerType = '';
  private pointerId = -1;
  private tap: { id: number; x: number; y: number } | null = null;

  constructor(
    private readonly scroller: HTMLElement,
    private readonly hooks: PointerHooks,
  ) {
    scroller.addEventListener('pointerdown', this.down);
    scroller.addEventListener('pointermove', this.move);
    scroller.addEventListener('pointerup', this.up);
    scroller.addEventListener('pointercancel', this.cancel);
    scroller.addEventListener('lostpointercapture', this.cancel);
  }

  get dragging(): boolean {
    return this.drag !== null;
  }

  // A mouse press on the text, from mousedown, whose detail is the click count.
  press(e: MouseEvent): void {
    if ((this.pointerType && this.pointerType !== 'mouse') || e.button !== 0) return;
    if (this.drag) this.end();
    if (this.hooks.inGap(e.clientY)) return;
    const offset = this.hooks.offsetAt(e.clientX, e.clientY, false);
    if (offset === null) {
      this.hooks.focus();
      return;
    }
    const count = e.detail >= 3 ? 3 : e.detail === 2 ? 2 : 1;
    let drag: Drag;
    if (count === 1) {
      const anchor = e.shiftKey ? this.hooks.selection().anchor : offset;
      drag = { unit: 'char', anchor: { start: anchor, end: anchor }, x: e.clientX, y: e.clientY };
    } else {
      const unit = count === 2 ? 'word' : 'line';
      const span = unit === 'word' ? this.hooks.wordAt(offset) : this.hooks.lineUnit(offset);
      drag = { unit, anchor: span, x: e.clientX, y: e.clientY };
    }
    this.drag = drag;
    try {
      this.scroller.setPointerCapture(this.pointerId);
    } catch {
      // The pointer is gone already, the next move without a button ends the drag.
    }
    if (drag.unit === 'char') this.hooks.select(drag.anchor.start, offset);
    else this.hooks.select(drag.anchor.start, drag.anchor.end);
    this.hooks.focus();
  }

  // One autoscroll step while a drag is held outside the visible box. True when it scrolled.
  step(): boolean {
    const d = this.drag;
    if (!d) return false;
    const box = this.hooks.visibleBox();
    const dx = edgeStep(d.x, box.left, box.right);
    const dy = edgeStep(d.y, box.top, box.bottom);
    if ((dx === 0 && dy === 0) || !this.hooks.autoscroll(dx, dy)) return false;
    this.extend(d);
    return true;
  }

  destroy(): void {
    this.drag = null;
    this.scroller.removeEventListener('pointerdown', this.down);
    this.scroller.removeEventListener('pointermove', this.move);
    this.scroller.removeEventListener('pointerup', this.up);
    this.scroller.removeEventListener('pointercancel', this.cancel);
    this.scroller.removeEventListener('lostpointercapture', this.cancel);
  }

  private readonly down = (e: PointerEvent) => {
    this.hooks.stopLineScroll();
    this.pointerType = e.pointerType;
    this.pointerId = e.pointerId;
    if (e.pointerType !== 'mouse' && e.isPrimary)
      this.tap = { id: e.pointerId, x: e.clientX, y: e.clientY };
  };

  private readonly move = (e: PointerEvent) => {
    const t = this.tap;
    if (t && e.pointerId === t.id && Math.hypot(e.clientX - t.x, e.clientY - t.y) > TAP_SLOP)
      this.tap = null;
    const d = this.drag;
    if (!d || e.pointerType !== 'mouse') return;
    // The button came up outside the window, where the page saw no release.
    if ((e.buttons & 1) === 0) {
      this.end();
      return;
    }
    d.x = e.clientX;
    d.y = e.clientY;
    this.extend(d);
    requestPump();
  };

  private readonly up = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') {
      if (this.drag) this.end();
      return;
    }
    const t = this.tap;
    this.tap = null;
    if (!t || e.pointerId !== t.id || this.hooks.inGap(e.clientY)) return;
    const offset = this.hooks.offsetAt(e.clientX, e.clientY, false);
    if (offset !== null) this.hooks.select(offset, offset);
    this.hooks.focus();
  };

  private readonly cancel = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && this.drag) this.end();
    else if (this.tap?.id === e.pointerId) this.tap = null;
  };

  private extend(d: Drag): void {
    const head = this.hooks.offsetAt(d.x, d.y, true);
    if (head === null) return;
    if (d.unit === 'char') {
      this.hooks.select(d.anchor.start, head);
      return;
    }
    const unit = d.unit === 'word' ? this.hooks.wordAt(head) : this.hooks.lineUnit(head);
    const [anchor, to] = extendUnits(d.anchor, unit);
    this.hooks.select(anchor, to);
  }

  private end(): void {
    this.drag = null;
    this.hooks.dragEnded();
  }
}

// The signed scroll step for a point past an edge of [low, high), zero inside.
function edgeStep(p: number, low: number, high: number): number {
  const distance = p < low ? p - low : p >= high ? p - high + 1 : 0;
  if (distance === 0) return 0;
  return (
    Math.sign(distance) * Math.round(Math.min(AUTOSCROLL_MAX, Math.max(2, Math.abs(distance) / 2)))
  );
}

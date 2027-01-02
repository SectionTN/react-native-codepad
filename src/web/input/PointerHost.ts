import { requestPump } from '../pump';
import { GestureMachine, type HandleKind } from './GestureMachine';
import { extendUnits, type Span } from './units';

// The largest autoscroll step, in pixels a frame.
const AUTOSCROLL_MAX = 40;
// How long after a click its second one can still come.
const SECOND_CLICK_MS = 300;
// What can end a press, on the whole page.
const ENDS = [
  'pointerup',
  'pointercancel',
  'lostpointercapture',
  'pointermove',
  'pointerdown',
  'blur',
];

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
  // The kind of every pointer that goes down on the editor, which decides whether handles show.
  pointerDown(kind: string): void;
  // Whether something waits for the end of a press, as the room of a strip does. Without it none is watched.
  waits(): boolean;
  // No pointer is down on the editor any more, and no second click is to come.
  released(): void;
  // The part of the editor the page shows, where a held drag starts to autoscroll.
  visibleBox(): Box;
  // Scrolls by the step, true when anything moved.
  autoscroll(dx: number, dy: number): boolean;
  dragEnded(): void;
  showInsertion(): void;
  handleAt(x: number, y: number): HandleKind | null;
  moveHandle(kind: HandleKind, x: number, y: number): void;
  endHandleDrag(): void;
  // At a page point for a right click, else at the selection.
  showMenu(at?: { x: number; y: number }): void;
  hideMenu(): void;
};

type Drag = { unit: 'char' | 'word' | 'line'; anchor: Span; x: number; y: number };

// The mouse selects by drag, double and triple click and Shift+click. Touch and pen run the gesture machine.
export class PointerHost {
  private drag: Drag | null = null;
  // The pointer of the last press, read by the mousedown that follows it.
  private pointerType = '';
  private pointerId = -1;
  // The pointers that are down on the editor, and the wait for a second click after the last one.
  private readonly held = new Set<number>();
  private settling: ReturnType<typeof setTimeout> | undefined;
  // The touch or pen pointer the machine follows.
  private touchId = -1;
  private wordAnchor: Span = { start: 0, end: 0 };
  // Set by a tap, a long press or a handle press, so the release focuses inside a user gesture and the keyboard opens.
  private focusOnUp = false;
  private longPressTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly gestures: GestureMachine;

  constructor(
    private readonly scroller: HTMLElement,
    private readonly hooks: PointerHooks,
  ) {
    this.gestures = new GestureMachine({
      offsetAt: (x, y) => hooks.offsetAt(x, y, true) ?? hooks.selection().head,
      inGap: (_x, y) => hooks.inGap(y),
      // Chrome blurs the textarea during a held handle as during a long press, so the release focuses it again.
      handleAt: (x, y) => {
        const kind = hooks.handleAt(x, y);
        if (kind) this.focusOnUp = true;
        return kind;
      },
      insideSelection: (offset) => {
        const { anchor, head } = hooks.selection();
        return (
          anchor !== head && offset >= Math.min(anchor, head) && offset <= Math.max(anchor, head)
        );
      },
      placeCaret: (offset) => {
        hooks.hideMenu();
        hooks.select(offset, offset);
        hooks.showInsertion();
        this.focusOnUp = true;
      },
      selectWord: (offset) => {
        this.wordAnchor = hooks.wordAt(offset);
        hooks.select(this.wordAnchor.start, this.wordAnchor.end);
        this.focusOnUp = true;
      },
      extendWords: (offset) => {
        const [anchor, head] = extendUnits(this.wordAnchor, hooks.wordAt(offset));
        hooks.select(anchor, head);
      },
      moveHandle: (kind, x, y) => hooks.moveHandle(kind, x, y),
      endHandleDrag: () => hooks.endHandleDrag(),
      showMenu: () => hooks.showMenu(),
      postLongPress: (ms) => {
        clearTimeout(this.longPressTimer);
        this.longPressTimer = setTimeout(() => this.gestures.longPress(), ms);
      },
      cancelLongPress: () => clearTimeout(this.longPressTimer),
    });
    scroller.addEventListener('pointerdown', this.down);
    scroller.addEventListener('pointermove', this.move);
    scroller.addEventListener('pointerup', this.up);
    scroller.addEventListener('pointercancel', this.cancel);
    scroller.addEventListener('lostpointercapture', this.lost);
    scroller.addEventListener('contextmenu', this.contextMenu);
    scroller.addEventListener('touchmove', this.touchMove, { passive: false });
  }

  // True while a mouse drag or a touch the editor holds runs, which write the textarea once at their end.
  get dragging(): boolean {
    return this.drag !== null || this.gestures.holdsTouch;
  }

  get holdsTouch(): boolean {
    return this.gestures.holdsTouch;
  }

  // The suggestion list took a tap at this point of the page.
  tapTaken(x: number, y: number, time: number): void {
    this.gestures.tapTaken(x, y, time);
  }

  // Whether a click at this point is the second half of that tap.
  tapRepeats(x: number, y: number, time: number): boolean {
    return this.gestures.tapRepeats(x, y, time);
  }

  // The text moved in the middle of a drag, which goes on from where its start is now.
  follow(at: (offset: number) => number): void {
    const moved = ({ start, end }: Span) => ({ start: at(start), end: at(end) });
    this.wordAnchor = moved(this.wordAnchor);
    if (this.drag) this.drag.anchor = moved(this.drag.anchor);
  }

  // True while the text must not move under a pointer.
  get pressed(): boolean {
    return this.held.size > 0 || this.settling !== undefined;
  }

  // A key or a text came, so no second click will.
  endWait(): void {
    if (this.settling === undefined) return;
    clearTimeout(this.settling);
    this.settling = undefined;
    this.hooks.released();
  }

  // A mouse press on the text, from mousedown, whose detail is the click count.
  press(e: MouseEvent): void {
    if ((this.pointerType && this.pointerType !== 'mouse') || e.button !== 0) return;
    if (this.drag) this.end();
    this.hooks.hideMenu();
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
    this.capture(this.pointerId);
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
    this.held.clear();
    this.listenForEnd(false);
    clearTimeout(this.settling);
    clearTimeout(this.longPressTimer);
    this.scroller.removeEventListener('pointerdown', this.down);
    this.scroller.removeEventListener('pointermove', this.move);
    this.scroller.removeEventListener('pointerup', this.up);
    this.scroller.removeEventListener('pointercancel', this.cancel);
    this.scroller.removeEventListener('lostpointercapture', this.lost);
    this.scroller.removeEventListener('contextmenu', this.contextMenu);
    this.scroller.removeEventListener('touchmove', this.touchMove);
  }

  private readonly down = (e: PointerEvent) => {
    this.hooks.stopLineScroll();
    this.pointerType = e.pointerType;
    this.pointerId = e.pointerId;
    if (this.hooks.waits()) this.hold(e.pointerId);
    this.hooks.pointerDown(e.pointerType);
    if (e.pointerType === 'mouse' || !e.isPrimary) return;
    this.touchId = e.pointerId;
    this.focusOnUp = false;
    this.capture(e.pointerId);
    this.gestures.down(e.clientX, e.clientY, e.timeStamp);
  };

  private readonly move = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') {
      if (e.pointerId === this.touchId) this.gestures.move(e.clientX, e.clientY, e.timeStamp);
      return;
    }
    const d = this.drag;
    if (!d) return;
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
    if (e.pointerId !== this.touchId) return;
    const held = this.gestures.holdsTouch;
    this.gestures.up(e.clientX, e.clientY, e.timeStamp);
    this.endTouch(held);
  };

  private readonly cancel = (e: PointerEvent) => {
    if (e.pointerType === 'mouse') {
      if (this.drag) this.end();
      return;
    }
    if (e.pointerId !== this.touchId) return;
    const held = this.gestures.holdsTouch;
    this.gestures.cancel();
    this.endTouch(held);
  };

  private hold(pointerId: number): void {
    clearTimeout(this.settling);
    this.settling = undefined;
    this.held.add(pointerId);
    this.listenForEnd(true);
  }

  private listenForEnd(on: boolean): void {
    const change = on ? 'addEventListener' : 'removeEventListener';
    for (const type of ENDS) window[change](type, this.ended, true);
  }

  // Heard on the page, since a press that began no drag has no capture and can end anywhere.
  private readonly ended = (e: Event) => {
    if (e.type === 'blur') {
      // A focus that moves inside the page comes here too.
      if (e.target !== window) return;
      this.held.clear();
    } else if (e.type === 'pointerdown') {
      // The first finger of a new touch, so the last ones are up, though nobody said so.
      const { pointerId, pointerType, isPrimary } = e as PointerEvent;
      if (!isPrimary || pointerType === 'mouse' || this.held.has(pointerId)) return;
      this.held.clear();
    } else {
      const { pointerId, pointerType, buttons, target } = e as PointerEvent;
      // A move with no button: it came up where the page heard nothing of it.
      if (e.type === 'pointermove' && (pointerType === 'touch' || buttons !== 0)) return;
      if (e.type === 'lostpointercapture' && target !== this.scroller) return;
      if (!this.held.delete(pointerId)) return;
    }
    if (this.held.size > 0) return;
    this.listenForEnd(false);
    clearTimeout(this.settling);
    this.settling = undefined;
    if (this.pointerType !== 'mouse') {
      this.hooks.released();
      return;
    }
    this.settling = setTimeout(() => {
      this.settling = undefined;
      this.hooks.released();
    }, SECOND_CLICK_MS);
  };

  // Capture moves from the pressed element to the scroller, and that element's loss must not end the drag.
  private readonly lost = (e: PointerEvent) => {
    if (e.target === this.scroller) this.cancel(e);
  };

  // Chrome opens its own menu and selection about 500 ms into a long press. A right click opens ours at the pointer.
  private readonly contextMenu = (e: MouseEvent) => {
    if (this.pointerType !== 'mouse') {
      e.preventDefault();
      return;
    }
    if (this.hooks.inGap(e.clientY)) return;
    e.preventDefault();
    const offset = this.hooks.offsetAt(e.clientX, e.clientY, false);
    const { anchor, head } = this.hooks.selection();
    const outside =
      offset !== null && (offset < Math.min(anchor, head) || offset > Math.max(anchor, head));
    if (outside) this.hooks.select(offset, offset);
    this.hooks.focus();
    this.hooks.showMenu({ x: e.clientX, y: e.clientY });
  };

  private readonly touchMove = (e: TouchEvent) => {
    if (this.gestures.holdsTouch && e.cancelable) e.preventDefault();
  };

  private endTouch(held: boolean): void {
    this.touchId = -1;
    if (held) this.hooks.dragEnded();
    if (this.focusOnUp) this.hooks.focus();
    this.focusOnUp = false;
  }

  private capture(pointerId: number): void {
    try {
      this.scroller.setPointerCapture(pointerId);
    } catch {
      // The pointer is gone already: a mouse drag then ends on the next move without a button.
    }
  }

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

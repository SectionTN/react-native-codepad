export type HandleKind = 'insertion' | 'start' | 'end';

export type GestureConfig = {
  touchSlop: number;
  doubleTapSlop: number;
  doubleTapTimeout: number;
  longPressTimeout: number;
};

// Android's ViewConfiguration defaults.
export const TOUCH_GESTURES: GestureConfig = {
  touchSlop: 8,
  doubleTapSlop: 100,
  doubleTapTimeout: 300,
  longPressTimeout: 400,
};

export type GestureHost = {
  offsetAt(x: number, y: number): number;
  // True over empty space a decoration opened under a line, where touches leave the caret alone.
  inGap(x: number, y: number): boolean;
  handleAt(x: number, y: number): HandleKind | null;
  insideSelection(offset: number): boolean;
  placeCaret(offset: number): void;
  selectWord(offset: number): void;
  extendWords(offset: number): void;
  moveHandle(kind: HandleKind, x: number, y: number): void;
  endHandleDrag(): void;
  showMenu(): void;
  postLongPress(ms: number): void;
  cancelLongPress(): void;
};

type State = 'idle' | 'pressed' | 'passed' | 'handleDrag' | 'longPressed' | 'wordDrag';

type Tap = { x: number; y: number; time: number };

// The touch state machine, as GestureMachine.kt without scrolling: past slop the browser scrolls and cancels.
export class GestureMachine {
  private state: State = 'idle';
  private handle: HandleKind | null = null;
  private downX = 0;
  private downY = 0;
  private lastTap: Tap | null = null;

  // The last tap that something in front of the text took, and whether the press under way is its second half.
  private taken: Tap | null = null;
  private secondHalf = false;

  constructor(
    private readonly host: GestureHost,
    private readonly config: GestureConfig = TOUCH_GESTURES,
  ) {}

  // True while the touch belongs to the editor, so the browser must not scroll with it.
  get holdsTouch(): boolean {
    return this.state === 'handleDrag' || this.state === 'longPressed' || this.state === 'wordDrag';
  }

  // A double tap that began on the suggestion list ends on the text when the list is gone by then.
  tapTaken(x: number, y: number, time: number): void {
    this.taken = { x, y, time };
  }

  // Whether a press or a click is the second half of that one.
  tapRepeats(x: number, y: number, time: number): boolean {
    return this.taken !== null && this.near(this.taken, x, y, time);
  }

  down(x: number, y: number, time: number): void {
    this.downX = x;
    this.downY = y;
    this.secondHalf = this.tapRepeats(x, y, time);
    this.handle = this.host.handleAt(x, y);
    if (this.handle) {
      this.state = 'handleDrag';
      return;
    }
    this.state = 'pressed';
    this.host.postLongPress(this.config.longPressTimeout);
  }

  move(x: number, y: number, _time: number): void {
    const far = Math.hypot(x - this.downX, y - this.downY) > this.config.touchSlop;
    switch (this.state) {
      case 'pressed':
        if (far) {
          this.host.cancelLongPress();
          this.state = 'passed';
        }
        break;
      case 'handleDrag':
        if (this.handle) this.host.moveHandle(this.handle, x, y);
        break;
      case 'longPressed':
        if (far) {
          this.state = 'wordDrag';
          this.host.extendWords(this.host.offsetAt(x, y));
        }
        break;
      case 'wordDrag':
        this.host.extendWords(this.host.offsetAt(x, y));
        break;
    }
  }

  up(x: number, y: number, time: number): void {
    this.host.cancelLongPress();
    const state = this.state;
    this.state = 'idle';
    if (state === 'pressed') this.tap(x, y, time);
    else if (state === 'handleDrag') this.host.endHandleDrag();
    else if (state === 'wordDrag') this.host.showMenu();
  }

  cancel(): void {
    this.host.cancelLongPress();
    const state = this.state;
    this.state = 'idle';
    if (state === 'handleDrag') this.host.endHandleDrag();
  }

  // The long press timer fired.
  longPress(): void {
    if (this.state !== 'pressed' || this.host.inGap(this.downX, this.downY)) return;
    this.state = 'longPressed';
    this.host.selectWord(this.host.offsetAt(this.downX, this.downY));
    this.host.showMenu();
  }

  private tap(x: number, y: number, time: number): void {
    if (this.secondHalf || this.host.inGap(x, y)) return;
    const offset = this.host.offsetAt(x, y);
    if (this.lastTap && this.near(this.lastTap, x, y, time)) {
      this.lastTap = null;
      this.host.selectWord(offset);
      return;
    }
    this.lastTap = { x, y, time };
    if (this.host.insideSelection(offset)) this.host.showMenu();
    else this.host.placeCaret(offset);
  }

  private near(tap: Tap, x: number, y: number, time: number): boolean {
    const { doubleTapTimeout, doubleTapSlop } = this.config;
    return time - tap.time <= doubleTapTimeout && Math.hypot(x - tap.x, y - tap.y) <= doubleTapSlop;
  }
}

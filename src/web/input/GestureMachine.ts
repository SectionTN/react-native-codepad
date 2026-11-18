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

// The touch state machine, as GestureMachine.kt without scrolling: past slop the browser scrolls and cancels.
export class GestureMachine {
  private state: State = 'idle';
  private handle: HandleKind | null = null;
  private downX = 0;
  private downY = 0;
  private lastTapTime = -1;
  private lastTapX = 0;
  private lastTapY = 0;

  constructor(
    private readonly host: GestureHost,
    private readonly config: GestureConfig = TOUCH_GESTURES,
  ) {}

  // True while the touch belongs to the editor, so the browser must not scroll with it.
  get holdsTouch(): boolean {
    return this.state === 'handleDrag' || this.state === 'longPressed' || this.state === 'wordDrag';
  }

  down(x: number, y: number, _time: number): void {
    this.downX = x;
    this.downY = y;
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
    if (this.host.inGap(x, y)) return;
    const offset = this.host.offsetAt(x, y);
    const c = this.config;
    const double =
      this.lastTapTime >= 0 &&
      time - this.lastTapTime <= c.doubleTapTimeout &&
      Math.hypot(x - this.lastTapX, y - this.lastTapY) <= c.doubleTapSlop;
    if (double) {
      this.lastTapTime = -1;
      this.host.selectWord(offset);
      return;
    }
    this.lastTapTime = time;
    this.lastTapX = x;
    this.lastTapY = y;
    if (this.host.insideSelection(offset)) this.host.showMenu();
    else this.host.placeCaret(offset);
  }
}

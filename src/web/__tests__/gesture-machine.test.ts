import { describe, expect, test } from '@jest/globals';
import { type GestureHost, GestureMachine, type HandleKind } from '../input/GestureMachine';

class FakeHost implements GestureHost {
  calls: string[] = [];
  handle: HandleKind | null = null;
  selected: [number, number] | null = null;
  gap: [number, number] | null = null;
  offsetAt = (x: number) => Math.trunc(x);
  inGap = (_x: number, y: number) => this.gap !== null && y >= this.gap[0] && y <= this.gap[1];
  handleAt = () => this.handle;
  insideSelection = (offset: number) =>
    this.selected !== null && offset >= this.selected[0] && offset <= this.selected[1];
  placeCaret = (offset: number) => void this.calls.push(`caret ${offset}`);
  selectWord = (offset: number) => void this.calls.push(`word ${offset}`);
  extendWords = (offset: number) => void this.calls.push(`extend ${offset}`);
  moveHandle = (kind: HandleKind, x: number) => void this.calls.push(`handle ${kind} ${x}`);
  endHandleDrag = () => void this.calls.push('handle end');
  showMenu = () => void this.calls.push('menu');
  postLongPress = (ms: number) => void this.calls.push(`timer ${ms}`);
  cancelLongPress = () => void this.calls.push('cancel');
}

describe('GestureMachine', () => {
  test('a tap or long press in a gap leaves the caret', () => {
    const h = new FakeHost();
    h.gap = [20, 40];
    const m = new GestureMachine(h);
    m.down(100, 30, 0);
    m.up(100, 30, 50);
    m.down(100, 30, 1000);
    m.longPress();
    m.up(100, 30, 1600);
    expect(h.calls).toEqual(['timer 400', 'cancel', 'timer 400', 'cancel']);
  });

  test('a tap places the caret', () => {
    const h = new FakeHost();
    const m = new GestureMachine(h);
    m.down(100, 10, 0);
    m.move(103, 12, 20);
    m.up(103, 12, 50);
    expect(h.calls).toEqual(['timer 400', 'cancel', 'caret 103']);
  });

  test('a tap inside the selection shows the menu', () => {
    const h = new FakeHost();
    h.selected = [90, 120];
    const m = new GestureMachine(h);
    m.down(100, 10, 0);
    m.up(100, 10, 50);
    expect(h.calls).toEqual(['timer 400', 'cancel', 'menu']);
  });

  // A list in front of the text takes the first half of a double tap and can be gone before the second.
  test('the second half of a double tap that began on a list does nothing', () => {
    const callsOf = (act: (m: GestureMachine) => void) => {
      const h = new FakeHost();
      const m = new GestureMachine(h);
      m.tapTaken(100, 10, 1000);
      act(m);
      return h.calls.filter((call) => call !== 'timer 400' && call !== 'cancel');
    };
    const tap = (m: GestureMachine, x: number, time: number) => {
      m.down(x, 10, time);
      m.up(x, 10, time + 50);
    };
    // It comes up after the 300 ms.
    expect(callsOf((m) => tap(m, 199, 1290))).toEqual([]);
    expect(callsOf((m) => tap(m, 199, 1301))).toEqual(['caret 199']);
    expect(callsOf((m) => tap(m, 201, 1100))).toEqual(['caret 201']);
    const third = callsOf((m) => {
      tap(m, 100, 1100);
      tap(m, 100, 1400);
    });
    expect(third).toEqual(['caret 100']);
    const long = callsOf((m) => {
      m.down(100, 10, 1100);
      m.longPress();
    });
    expect(long).toEqual(['word 100', 'menu']);
  });

  test('a second tap within 300 ms and 100 px selects the word', () => {
    const h = new FakeHost();
    const m = new GestureMachine(h);
    m.down(100, 10, 0);
    m.up(100, 10, 50);
    m.down(180, 12, 200);
    m.up(180, 12, 240);
    expect(h.calls.at(-1)).toBe('word 180');
    m.down(180, 12, 400);
    m.up(180, 12, 450);
    expect(h.calls.at(-1)).toBe('caret 180');
    m.down(180, 12, 1000);
    m.up(180, 12, 1050);
    expect(h.calls.at(-1)).toBe('caret 180');
    m.down(300, 12, 1200);
    m.up(300, 12, 1250);
    expect(h.calls.at(-1)).toBe('caret 300');
  });

  test('a long press selects, then extends by words, and the release shows the menu', () => {
    const h = new FakeHost();
    const m = new GestureMachine(h);
    m.down(100, 10, 0);
    m.longPress();
    expect(h.calls).toEqual(['timer 400', 'word 100', 'menu']);
    m.move(104, 10, 500);
    expect(h.calls.length).toBe(3);
    m.move(130, 10, 520);
    expect(h.calls.at(-1)).toBe('extend 130');
    m.up(130, 10, 600);
    expect(h.calls.at(-1)).toBe('menu');
  });

  test('a handle drag moves the handle and the release ends it', () => {
    const h = new FakeHost();
    h.handle = 'end';
    const m = new GestureMachine(h);
    m.down(100, 10, 0);
    m.move(120, 10, 10);
    m.up(120, 10, 20);
    expect(h.calls).toEqual(['handle end 120', 'cancel', 'handle end']);
  });

  test('a move past slop before the long press cancels it and taps nothing', () => {
    const h = new FakeHost();
    const m = new GestureMachine(h);
    m.down(100, 100, 0);
    m.move(100, 80, 20);
    m.longPress();
    m.up(100, 60, 40);
    expect(h.calls).toEqual(['timer 400', 'cancel', 'cancel']);
  });

  test('holdsTouch is true only in a handle drag, a long press and a word drag', () => {
    const h = new FakeHost();
    const m = new GestureMachine(h);
    const held: boolean[] = [];
    m.down(100, 10, 0);
    held.push(m.holdsTouch);
    m.longPress();
    held.push(m.holdsTouch);
    m.move(140, 10, 500);
    held.push(m.holdsTouch);
    m.up(140, 10, 600);
    held.push(m.holdsTouch);
    h.handle = 'start';
    m.down(100, 10, 1000);
    held.push(m.holdsTouch);
    m.cancel();
    held.push(m.holdsTouch);
    h.handle = null;
    m.down(100, 10, 2000);
    m.move(100, 40, 2010);
    held.push(m.holdsTouch);
    expect(held).toEqual([false, true, true, false, true, false, false]);
  });
});

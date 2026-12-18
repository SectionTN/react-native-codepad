import { expect, test } from '@jest/globals';
import { keyboardOverlap, keyboardTopIn } from '../input/keyboardInset';

test('the keyboard covers what lies below the visual viewport', () => {
  expect(keyboardOverlap(800, 0, 500, 900)).toBe(300);
  expect(keyboardOverlap(400, 0, 500, 900)).toBe(0);
  expect(keyboardOverlap(800, 100, 500, 900)).toBe(200);
});

test('an editor that runs past the window with no keyboard gets no inset', () => {
  expect(keyboardOverlap(1100, 0, 900, 900)).toBe(0);
  expect(keyboardOverlap(1100, 0, 500, 900)).toBe(400);
});

test('the keyboard top is out of reach with no window, no visual viewport or a pinch zoom', () => {
  const global = globalThis as { window?: unknown };
  // The jest preset makes window the global itself: take it away for the test and put it back after.
  const preset = Object.getOwnPropertyDescriptor(globalThis, 'window');
  try {
    delete global.window;
    expect(typeof window).toBe('undefined');
    expect(keyboardTopIn()).toBe(Number.MAX_SAFE_INTEGER);
    global.window = {};
    expect(keyboardTopIn()).toBe(Number.MAX_SAFE_INTEGER);
    global.window = { visualViewport: { scale: 2, offsetTop: 40, height: 300 } };
    expect(keyboardTopIn()).toBe(Number.MAX_SAFE_INTEGER);
    global.window = { visualViewport: { scale: 1, offsetTop: 40, height: 300 } };
    expect(keyboardTopIn()).toBe(340);
  } finally {
    delete global.window;
    if (preset) Object.defineProperty(globalThis, 'window', preset);
  }
});

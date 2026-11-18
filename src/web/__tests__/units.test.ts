import { describe, expect, test } from '@jest/globals';
import { extendUnits, type LineSource, lineUnit } from '../input/units';

// Lines of 'ab\ncd\r\nef': starts 0, 3, 7.
const doc: LineSource = {
  length: 9,
  lineCount: 3,
  lineAt: (offset) => (offset < 3 ? 0 : offset < 7 ? 1 : 2),
  lineStart: (line) => [0, 3, 7][line] as number,
  lineEnd: (line) => [2, 5, 9][line] as number,
};

describe('extendUnits', () => {
  test('a head after the anchor word ends at the end of its word', () => {
    expect(extendUnits({ start: 4, end: 7 }, { start: 12, end: 15 })).toEqual([4, 15]);
    expect(extendUnits({ start: 4, end: 7 }, { start: 4, end: 7 })).toEqual([4, 7]);
  });

  test('a head before the anchor word ends at its start and keeps the anchor word', () => {
    expect(extendUnits({ start: 4, end: 7 }, { start: 0, end: 3 })).toEqual([7, 0]);
  });
});

describe('lineUnit', () => {
  test('lineUnit takes the newline except on the last line', () => {
    expect(lineUnit(doc, 1)).toEqual({ start: 0, end: 3 });
    expect(lineUnit(doc, 5)).toEqual({ start: 3, end: 7 });
    expect(lineUnit(doc, 8)).toEqual({ start: 7, end: 9 });
  });
});

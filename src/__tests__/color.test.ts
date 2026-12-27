import { expect, it } from '@jest/globals';
import { contrast, parseColor, toHex } from '../color';

it.each([
  ['#abc', [170, 187, 204, 1]],
  ['#abc8', [170, 187, 204, 136 / 255]],
  [' #AABBCC ', [170, 187, 204, 1]],
  ['#aabbcc80', [170, 187, 204, 128 / 255]],
  ['rgb(1, 2, 300)', [1, 2, 255, 1]],
  ['rgba(1,2,3,.5)', [1, 2, 3, 0.5]],
  ['rgba(1,2,3,7)', [1, 2, 3, 1]],
])('reads %s', (value, channels) => {
  expect(parseColor(value)).toEqual(channels);
});

it.each([
  ['red'],
  ['#12345'],
  ['#ggg'],
  [''],
  ['rgba(1,2,3,0.5.5)'],
  ['rgb(1 2 3)'],
  ['hsl(0, 0%, 0%)'],
  [null],
  [7],
])('takes %p for no color', (value) => {
  expect(parseColor(value)).toBeNull();
});

it('gives the contrast of WCAG', () => {
  const [white, black, gray] = [parseColor('#fff'), parseColor('#000'), parseColor('#767676')];
  if (!white || !black || !gray) throw new Error('no color');
  expect(contrast(white, black)).toBeCloseTo(21, 5);
  expect(contrast(gray, white)).toBeCloseTo(4.54, 2);
  expect(contrast(white, gray)).toBeCloseTo(4.54, 2);
});

it('writes the alpha only when there is one', () => {
  expect(toHex([1, 2, 255, 1])).toBe('#0102ff');
  expect(toHex([1, 2, 255, 0.5])).toBe('#0102ff80');
});

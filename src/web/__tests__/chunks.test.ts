import { describe, expect, test } from '@jest/globals';
import { chunkBreaks, TEXT_CHUNK } from '../chunks';

describe('chunkBreaks', () => {
  test('a 10000-letter run with no break splits at 4096 and 8192', () => {
    expect(TEXT_CHUNK).toBe(4096);
    expect(chunkBreaks('a'.repeat(10000), TEXT_CHUNK)).toEqual([4096, 8192]);
  });

  test('a space within 256 units before the limit takes the split', () => {
    const text = `${'a'.repeat(4000)} ${'a'.repeat(6000)}`;
    expect(chunkBreaks(text, TEXT_CHUNK)).toEqual([4001, 8097]);
  });

  test('a break more than 256 units before the limit is not used', () => {
    const text = `${'a'.repeat(3800)};${'a'.repeat(1000)}`;
    expect(chunkBreaks(text, TEXT_CHUNK)).toEqual([4096]);
  });

  test('a surrogate pair at the limit stays whole', () => {
    const text = `${'a'.repeat(4095)}\u{1F600}${'a'.repeat(100)}`;
    expect(chunkBreaks(text, TEXT_CHUNK)).toEqual([4095]);
  });

  test('a run at or under the limit is not split', () => {
    expect(chunkBreaks('a'.repeat(4096), TEXT_CHUNK)).toEqual([]);
  });

  test('a limit under 2 is refused, since a surrogate pair could then never split', () => {
    expect(() => chunkBreaks('\u{1F600}', 1)).toThrow('chunk limit must be at least 2');
  });
});

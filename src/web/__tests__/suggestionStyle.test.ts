import { expect, test } from '@jest/globals';
import { popupColors } from '../../completionStyle';
import { githubDark } from '../../themes/githubDark';
import type { CompletionKind } from '../../types';
import { badgeFor, labelParts } from '../suggestionStyle';

test('gives a kind its badge, and one it does not know the badge of a plain name', () => {
  const popup = popupColors(githubDark);
  expect(badgeFor(popup, 'keyword').letter).toBe('k');
  expect(badgeFor(popup, 'macro' as CompletionKind)).toBe(badgeFor(popup, 'text'));
  expect(badgeFor(popup, 'text').letter).toBe('');
});

test('a label is cut into matched and other letters, and never inside a letter', () => {
  const cut = (label: string, at: number[]) =>
    labelParts(label, at).map(({ text, matched }) => (matched ? `[${text}]` : text));
  expect(cut('MAX_RETRIES', [4, 5, 6])).toEqual(['MAX_', '[RET]', 'RIES']);
  expect(cut('reset', [])).toEqual(['reset']);
  // One half of an emoji, an emoji of several, a letter with its mark, a flag.
  expect(cut('a\u{1F600}b', [2])).toEqual(['a', '[\u{1F600}]', 'b']);
  expect(cut('\u{1F469}\u200D\u{1F4BB}x', [0])).toEqual(['[\u{1F469}\u200D\u{1F4BB}]', 'x']);
  expect(cut('cafe\u0301s', [3])).toEqual(['caf', '[e\u0301]', 's']);
  expect(cut('\u{1F1F9}\u{1F1F3}n', [2])).toEqual(['[\u{1F1F9}\u{1F1F3}]', 'n']);
  for (const label of ['\u0301x', 'a\nb', '\uD83D', ''])
    expect(cut(label, []).join('')).toBe(label);
});

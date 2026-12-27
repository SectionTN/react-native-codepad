import { expect, test } from '@jest/globals';
import { popupColors } from '../../completionStyle';
import { githubDark } from '../../themes/githubDark';
import type { CompletionKind } from '../../types';
import { badgeFor } from '../suggestionStyle';

test('gives a kind its badge, and one it does not know the badge of a plain name', () => {
  const popup = popupColors(githubDark);
  expect(badgeFor(popup, 'keyword').letter).toBe('k');
  expect(badgeFor(popup, 'macro' as CompletionKind)).toBe(badgeFor(popup, 'text'));
  expect(badgeFor(popup, 'text').letter).toBe('');
});

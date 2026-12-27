import { COMPLETION_KINDS, COUNTED } from '../completions';
import type {
  NativeCompletionLabels,
  NativeKindBadge,
  NativePopupColors,
} from '../specs/CodeEditorView.nitro';
import type { CompletionKind } from '../types';

const DIGIT = /^\p{Nd}$/u;
const DIGITS = /\p{Nd}+/gu;

// The zero of the script a digit belongs to. Unicode keeps the ten digits of a script in a row, from zero up.
function zeroOf(digit: number): number {
  let first = digit;
  while (DIGIT.test(String.fromCodePoint(first - 1))) first--;
  return digit - ((digit - first) % 10);
}

/** What a screen reader says for a list of n. Above 100 the number takes the place of each 100, in the digits of the text. */
export function countLabel({ counts }: NativeCompletionLabels, n: number): string {
  if (n <= COUNTED) return counts[n - 1] ?? '';
  return (counts[COUNTED - 1] ?? '').replace(DIGITS, (run) => {
    const points = Array.from(run, (digit) => digit.codePointAt(0) as number);
    const zero = zeroOf(points[0] as number);
    const values = points.map((point) => point - zero);
    const oneScript = values.every((value) => value >= 0 && value <= 9);
    if (!oneScript || Number(values.join('')) !== COUNTED) return run;
    return Array.from(String(n), (digit) => String.fromCodePoint(zero + Number(digit))).join('');
  });
}

/** What a screen reader says for a kind, empty for one that says nothing. */
export function kindLabel({ kinds }: NativeCompletionLabels, kind: CompletionKind): string {
  return kinds[COMPLETION_KINDS.indexOf(kind)] ?? '';
}

/** The badge of a kind, and the one of a plain name for a kind the list does not know. */
export function badgeFor({ badges }: NativePopupColors, kind: CompletionKind): NativeKindBadge {
  const known = badges[COMPLETION_KINDS.indexOf(kind)];
  return known ?? (badges[badges.length - 1] as NativeKindBadge);
}

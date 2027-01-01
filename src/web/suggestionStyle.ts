/// <reference lib="dom" />
import { COMPLETION_KINDS, COUNTED } from '../completions';
import type {
  NativeCompletionLabels,
  NativeKindBadge,
  NativePopupColors,
} from '../specs/CodeEditorView.nitro';
import type { CompletionKind } from '../types';
import type { CompletionRow } from './core/Completions';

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

// The fonts and sizes of the list in CSS pixels, the same as long as it is open.
export type SuggestionStyle = {
  // The editor's own font.
  family: string;
  labelSize: number;
  // Of the detail and of the letter in the badge.
  smallSize: number;
  // The side of the badge's square.
  badge: number;
  rowHeight: number;
};

export const SYSTEM_FONT = 'system-ui, sans-serif';
const MIN_LABEL = 12;
const MAX_LABEL = 20;
const LABEL_LINE = 1.4;
const ROW_SPACE = 8;
const ROW_HEIGHT = 28;
// A row a finger can hit.
const TOUCH_ROW_HEIGHT = 40;

export function suggestionStyle(family: string, fontSize: number, touch: boolean): SuggestionStyle {
  const labelSize = Math.min(Math.max(fontSize, MIN_LABEL), MAX_LABEL);
  const line = Math.round(labelSize * LABEL_LINE) + ROW_SPACE;
  return {
    family,
    labelSize,
    smallSize: labelSize - 2,
    badge: Math.max(20, Math.round(labelSize) + 6),
    rowHeight: toPixels(Math.max(touch ? TOUCH_ROW_HEIGHT : ROW_HEIGHT, line)),
  };
}

/** The nearest whole pixel of the screen. */
export function toPixels(length: number): number {
  const ratio = globalThis.devicePixelRatio || 1;
  return Math.round(length * ratio) / ratio;
}

/** The scroll nearest to at that shows a row with one more on each side, so that the one that fades is another. */
export function scrollToRow(
  at: number,
  row: number,
  from: number,
  rows: number,
  rowHeight: number,
  height: number,
): number {
  const more = height >= rowHeight * 2 ? rowHeight : 0;
  const highest = Math.max(0, row * rowHeight - more);
  const lowest = (row + 1) * rowHeight + more - height;
  // Where both do not fit, the side the highlight moves to counts.
  const to =
    row >= from ? Math.max(Math.min(at, highest), lowest) : Math.min(Math.max(at, lowest), highest);
  return Math.max(0, Math.min(to, rows * rowHeight - height));
}

export type LabelPart = { text: string; matched: boolean };

// What a person reads as one letter: a character with its marks, an emoji made of several, a flag.
const LETTER = /\p{RI}\p{RI}|\P{M}(?:\p{M}|\p{EMod}|\u200d\P{M})*|\p{M}+/gu;
const PLAIN = /^[ -~]*$/;

/** The label in runs of letters that matched or not. at holds the matched offsets in UTF-16 units. */
export function labelParts(label: string, at: readonly number[]): LabelPart[] {
  const matched = new Set(at);
  const letters = PLAIN.test(label) ? Array.from(label) : (label.match(LETTER) ?? []);
  const parts: LabelPart[] = [];
  let start = 0;
  for (const text of letters) {
    const end = start + text.length;
    let hit = false;
    for (; start < end; start++) hit ||= matched.has(start);
    const last = parts[parts.length - 1];
    if (last?.matched === hit) last.text += text;
    else parts.push({ text, matched: hit });
  }
  return parts;
}

/** What a screen reader says for a row. */
export function rowName(row: CompletionRow, labels: NativeCompletionLabels): string {
  return [row.label, kindLabel(labels, row.kind), row.detail].filter(Boolean).join(', ');
}

// The widths of texts by font. Room for the longest list with a few fonts.
const MOST_WIDTHS = 50_000;
const widths = new Map<string, number>();
let canvas: CanvasRenderingContext2D | null = null;

/** The width of a text in a font as CSS writes it. Measured once, with no layout of the page. */
export function textWidth(text: string, font: string): number {
  const key = `${font}\n${text}`;
  const known = widths.get(key);
  if (known !== undefined) return known;
  canvas ??= document.createElement('canvas').getContext('2d');
  if (!canvas) return 0;
  canvas.font = font;
  const { width } = canvas.measureText(text);
  if (widths.size >= MOST_WIDTHS) widths.clear();
  widths.set(key, width);
  return width;
}

/** After a font of the page loaded, a name can stand for other letters. */
export function forgetWidths(): void {
  widths.clear();
}

/** The width of a label. In bold, which the letters that matched have and which is never narrower. */
export function labelWidth(label: string, { labelSize, family }: SuggestionStyle): number {
  return Math.ceil(textWidth(label, `700 ${labelSize}px ${family}`));
}

export function smallWidth(text: string, { smallSize }: SuggestionStyle): number {
  return Math.ceil(textWidth(text, `${smallSize}px ${SYSTEM_FONT}`));
}

import { parseColor, toHex } from '../color';
import type { SnippetStop } from './core/Snippets';

// How much of the theme's foreground a box and the line around it have.
const FILL = 0.09;
const LINE = 0.35;
// How far a box stands out of its text on each side, so a selection leaves the line in view.
const OUTSIDE = 1;

// The edges of something on the page, as a DOMRect has them.
type Edges = { left: number; top: number; right: number; bottom: number };
export type StopBox = { left: number; top: number; width: number; height: number };

/** The colors of a placeholder's box, null for a part it has not. An empty one is all line, so that it can be seen. */
export function stopColors(
  { range, current, copy, last }: SnippetStop,
  foreground: string,
): { fill: string | null; line: string | null } {
  const [r, g, b, a] = parseColor(foreground) ?? [0, 0, 0, 1];
  const empty = range.start === range.end;
  return {
    fill: last || empty ? null : toHex([r, g, b, a * FILL]),
    line: current || copy || last || empty ? toHex([r, g, b, a * LINE]) : null,
  };
}

/** The boxes behind the texts at rects, seen from their line: one for each run on a row. text: where letters stand in a row. */
export function stopBoxes(
  rects: readonly Edges[],
  line: Edges,
  rowHeight: number,
  text: { top: number; bottom: number },
): StopBox[] {
  const runs: { row: number; left: number; right: number }[] = [];
  const placed = rects.map(({ left, top, right, bottom }) => ({
    row: Math.max(0, Math.floor(((top + bottom) / 2 - line.top) / rowHeight)),
    left: left - line.left,
    right: Math.min(right, line.right) - line.left,
  }));
  for (const next of placed.sort((a, b) => a.row - b.row || a.left - b.left)) {
    const last = runs[runs.length - 1];
    // Each color of the text is a rect of its own.
    if (last?.row === next.row && next.left - last.right < 1)
      last.right = Math.max(last.right, next.right);
    else runs.push(next);
  }
  const top = Math.max(0, text.top - OUTSIDE);
  const height = Math.min(rowHeight, text.bottom + OUTSIDE) - top;
  return runs.map(({ row, left, right }) => ({
    left: left - OUTSIDE,
    top: row * rowHeight + top,
    width: right - left + 2 * OUTSIDE,
    height,
  }));
}

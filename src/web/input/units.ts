export type Span = { start: number; end: number };

export type LineSource = {
  readonly length: number;
  readonly lineCount: number;
  lineAt(offset: number): number;
  lineStart(line: number): number;
  lineEnd(line: number): number;
};

// A selection from the anchor unit to the far edge of the unit under the point, keeping the anchor unit whole.
export function extendUnits(anchor: Span, unit: Span): [anchor: number, head: number] {
  if (unit.start >= anchor.start) return [anchor.start, Math.max(unit.end, anchor.end)];
  return [anchor.end, unit.start];
}

// The line under the offset with its newline, or up to the end of the text on the last line.
export function lineUnit(doc: LineSource, offset: number): Span {
  const line = doc.lineAt(offset);
  const start = doc.lineStart(line);
  const end = line < doc.lineCount - 1 ? doc.lineStart(line + 1) : doc.lineEnd(line);
  return { start, end };
}

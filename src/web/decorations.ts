/// <reference lib="dom" />
// Underline geometry, the same as DecorationPainter.kt: Chrome's wavy underline, measured at 14 px for thickness 1 to 4.

export function waveHalf(thickness: number): number {
  return (4 * thickness + 0.375) / 2;
}

// How far the centre line swings to either side.
export function waveAmplitude(thickness: number): number {
  return 0.875 * thickness;
}

// SVG path data, one quadratic per half wave, leaving the left edge on the centre line heading down.
export function wavePath(left: number, right: number, centre: number, thickness: number): string {
  const half = waveHalf(thickness);
  const swing = 2 * waveAmplitude(thickness);
  let d = `M${left} ${centre}`;
  let down = true;
  for (let x = left; x < right; x += half) {
    d += ` Q${x + half / 2} ${centre + (down ? swing : -swing)} ${x + half} ${centre}`;
    down = !down;
  }
  return d;
}

// The top of a solid underline below its row's top: offset below the baseline, on a whole pixel like a browser draws it.
export function solidTop(baseline: number, offset: number): number {
  return Math.round(baseline + offset);
}

// One underline drawn as a background layer of the span over its text, placed from the span's top.
export type UnderlineLayer = {
  image: string;
  size: string;
  position: string;
  repeat: string;
  // Where the layer starts and ends below the span's top, so the span can grow its box to show it.
  top: number;
  bottom: number;
};

export function underlineLayer(
  color: string,
  style: 'solid' | 'wavy' | undefined,
  thickness: number,
  offset: number,
  baseline: number,
  boxTop: number,
): UnderlineLayer {
  if (style !== 'wavy') {
    const height = Math.max(1, Math.round(thickness));
    const y = solidTop(baseline, offset) - boxTop;
    return {
      image: `linear-gradient(${color},${color})`,
      size: `100% ${height}px`,
      position: `0 ${y}px`,
      repeat: 'no-repeat',
      top: y,
      bottom: y + height,
    };
  }
  // One wavelength per tile, its centre a thickness below a solid line's top as native draws it.
  const pad = waveAmplitude(thickness) + thickness;
  const period = 2 * waveHalf(thickness);
  const top = baseline + offset + thickness - pad - boxTop;
  const path = wavePath(0, period, pad, thickness);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${period}" height="${2 * pad}"><path d="${path}" fill="none" stroke="${color}" stroke-width="${thickness}"/></svg>`;
  return {
    image: `url("data:image/svg+xml,${encodeURIComponent(svg)}")`,
    size: `${period}px ${2 * pad}px`,
    position: `0 ${top}px`,
    repeat: 'repeat-x',
    top,
    bottom: top + 2 * pad,
  };
}

// An underline span a piece sits in. Pieces with the same id share one span.
export type UnderlineLink<U> = { id: number; u: U };

// Runs cut at every underline edge, each with the underline spans it sits in, outermost first. An underline stays one span while the ones inside it close first, so its wave keeps its phase. A partial overlap reopens the one that goes on.
export function underlinePieces<R extends { text: string }, U extends { a: number; b: number }>(
  runs: R[],
  under: U[],
): (R & { chain: UnderlineLink<U>[] })[] {
  const text = runs.map((r) => r.text).join('');
  // An edge between the two halves of a surrogate pair moves out to the pair, so no piece splits a character.
  const edge = (o: number, back: boolean) => {
    const c = Math.min(Math.max(o, 0), text.length);
    const split =
      c > 0 &&
      c < text.length &&
      isHighSurrogate(text.charCodeAt(c - 1)) &&
      isLowSurrogate(text.charCodeAt(c));
    return split ? (back ? c - 1 : c + 1) : c;
  };
  type Span = { u: U; i: number; a: number; b: number };
  const events = new Map<number, { start: Span[]; end: Span[] }>();
  const at = (o: number) => {
    const e = events.get(o) ?? { start: [], end: [] };
    events.set(o, e);
    return e;
  };
  under.forEach((u, i) => {
    const s = { u, i, a: edge(u.a, true), b: edge(u.b, false) };
    if (s.a >= s.b) return;
    at(s.a).start.push(s);
    at(s.b).end.push(s);
  });
  const cuts = [...events.keys()].sort((x, y) => x - y);
  // The open spans outermost first, each with its place, so an end finds what closes after it at once.
  let open: UnderlineLink<U>[] = [];
  const spans: Span[] = [];
  const place = new Map<Span, number>();
  let next = 0;
  const step = (o: number) => {
    const e = events.get(o) as { start: Span[]; end: Span[] };
    let keep = spans.length;
    for (const s of e.end) keep = Math.min(keep, place.get(s) ?? keep);
    const opening: Span[] = [];
    const ended = new Set(e.end);
    for (const s of spans.splice(keep)) {
      place.delete(s);
      if (!ended.has(s)) opening.push(s);
    }
    opening.push(...e.start);
    if (keep === open.length && opening.length === 0) return;
    // The longer ones open outside, and the same text nests in list order so the later one draws on top.
    opening.sort((x, y) => y.u.b - x.u.b || x.i - y.i);
    open = open.slice(0, keep);
    for (const s of opening) {
      place.set(s, spans.length);
      spans.push(s);
      open.push({ id: next++, u: s.u });
    }
  };
  const out: (R & { chain: UnderlineLink<U>[] })[] = [];
  let c = 0;
  let start = 0;
  for (const run of runs) {
    const end = start + run.text.length;
    let from = start;
    for (;;) {
      while (c < cuts.length && (cuts[c] as number) <= from) step(cuts[c++] as number);
      const to = c < cuts.length && (cuts[c] as number) < end ? (cuts[c] as number) : end;
      // A piece's chain is never changed after it is handed out: a change copies it first.
      out.push({ ...run, text: run.text.slice(from - start, to - start), chain: open });
      if (to >= end) break;
      from = to;
    }
    start = end;
  }
  return out;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

// A span's box in a row, from the row's top: the area an inline background paints in.
export function measureTextBox(root: HTMLElement): { top: number; bottom: number } {
  const line = document.createElement('div');
  line.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;';
  const span = document.createElement('span');
  span.textContent = '0';
  line.append(span);
  root.append(line);
  const top = line.getBoundingClientRect().top;
  const box = span.getBoundingClientRect();
  line.remove();
  return { top: box.top - top, bottom: box.bottom - top };
}

// From a row's top to its text baseline, in the root's font and line height.
export function measureBaseline(root: HTMLElement): number {
  const line = document.createElement('div');
  line.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;';
  line.textContent = '0';
  const mark = document.createElement('span');
  mark.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline;';
  line.append(mark);
  root.append(line);
  const baseline = mark.getBoundingClientRect().top - line.getBoundingClientRect().top;
  line.remove();
  return baseline;
}

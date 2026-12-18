import { expect, test } from '@jest/globals';
import { solidTop, underlineLayer, underlinePieces, wavePath } from '../decorations';

test('a wave starts on the centre line heading down, half a wavelength per curve', () => {
  const d = wavePath(0, 10, 5, 1);
  // Thickness 1: half wavelength (4 + 0.375) / 2, swing 0.875 drawn as a control point twice as far.
  expect(d.startsWith('M0 5 Q1.09375 6.75 2.1875 5 Q3.28125 3.25 4.375 5')).toBe(true);
  const ends = [...d.matchAll(/Q\S+ \S+ (\S+) /g)].map((m) => Number(m[1]));
  expect(ends).toHaveLength(5);
  expect(ends.at(-1)).toBeGreaterThanOrEqual(10);
});

test('a wave scales with the thickness', () => {
  const d = wavePath(4, 6, 0, 2);
  expect(d.startsWith('M4 0 Q6.09375 3.5 8.1875 0')).toBe(true);
});

test('a solid underline sits offset below the baseline, on a whole pixel', () => {
  expect(solidTop(14.6, 2)).toBe(17);
  expect(solidTop(14.4, 2)).toBe(16);
});

test('a solid underline layer sits where the bar sat, measured from the text box top', () => {
  const layer = underlineLayer('red', 'solid', 2, 4, 14.6, 1);
  expect(layer.position).toBe('0 18px');
  expect(layer.size).toBe('100% 2px');
  expect(layer.repeat).toBe('no-repeat');
  expect(layer.bottom).toBe(20);
});

test('a wavy underline layer tiles one wavelength of the native wave', () => {
  const layer = underlineLayer('blue', 'wavy', 1, 2, 14.6, 1);
  // Wavelength (4 + 0.375), box twice the amplitude plus the thickness, centre a thickness below a bar's top.
  expect(layer.size).toBe('4.375px 3.75px');
  expect(layer.position).toBe(`0 ${14.6 + 2 + 1 - 1.875 - 1}px`);
  expect(layer.repeat).toBe('repeat-x');
  expect(decodeURIComponent(layer.image)).toContain('M0 1.875 Q1.09375 3.625 2.1875 1.875');
});

// Each piece's text and the ids of the underline spans it sits in, outermost first.
const chains = (pieces: { text: string; chain: { id: number }[] }[]) =>
  pieces.map((p) => [p.text, p.chain.map((c) => c.id)]);

test('one underline over several syntax runs is one span', () => {
  const runs = [
    { key: 'a', text: 'foo' },
    { key: 'b', text: '.' },
    { key: 'a', text: 'bar' },
  ];
  expect(chains(underlinePieces(runs, [{ a: 0, b: 7 }]))).toEqual([
    ['foo', [0]],
    ['.', [0]],
    ['bar', [0]],
  ]);
});

test('a short underline inside a long one opens inside it, so the long wave runs on', () => {
  const pieces = underlinePieces(
    [{ key: '', text: 'abcdefghij' }],
    [
      { a: 0, b: 10 },
      { a: 3, b: 5 },
    ],
  );
  expect(chains(pieces)).toEqual([
    ['abc', [0]],
    ['de', [0, 1]],
    ['fghij', [0]],
  ]);
});

test('a partial overlap reopens the underline that goes on, bare text outside', () => {
  const pieces = underlinePieces(
    [{ key: '', text: 'abcdefgh' }],
    [
      { a: 0, b: 4 },
      { a: 2, b: 6 },
    ],
  );
  expect(chains(pieces)).toEqual([
    ['ab', [0]],
    ['cd', [0, 1]],
    ['ef', [2]],
    ['gh', []],
  ]);
});

test('underlines on the same text nest in their order, so the later one draws on top', () => {
  const first = { a: 0, b: 3 };
  const second = { a: 0, b: 3 };
  const [piece] = underlinePieces([{ key: '', text: 'abc' }], [first, second]);
  expect(piece?.chain.map((c) => c.u)).toEqual([first, second]);
  expect(piece?.chain[1]?.u).toBe(second);
});

test('an underline edge inside a surrogate pair moves out to the pair, so no piece splits the emoji', () => {
  const pieces = underlinePieces([{ key: '', text: 'A\u{1F600}B' }], [{ a: 1, b: 2 }]);
  expect(chains(pieces)).toEqual([
    ['A', []],
    ['\u{1F600}', [0]],
    ['B', []],
  ]);
});

// The cut-by-cut splitter the sweep replaced, kept to check the nesting order on random underlines.
function slowPieces<R extends { text: string }, U extends { a: number; b: number }>(
  runs: R[],
  under: U[],
) {
  const cuts = [...new Set(under.flatMap((u) => [u.a, u.b]))].sort((x, y) => x - y);
  const out: (R & { chain: { id: number; u: U }[] })[] = [];
  let open: { id: number; u: U }[] = [];
  let next = 0;
  let at = 0;
  for (const run of runs) {
    const end = at + run.text.length;
    let from = at;
    for (const to of [...cuts.filter((c) => c > at && c < end), end]) {
      const over = under.filter((u) => u.a < to && u.b > from);
      let keep = 0;
      while (keep < open.length && over.includes((open[keep] as { u: U }).u)) keep++;
      open = open.slice(0, keep);
      const opening = over
        .filter((u) => !open.some((l) => l.u === u))
        .sort((x, y) => y.b - x.b || under.indexOf(x) - under.indexOf(y));
      for (const u of opening) open.push({ id: next++, u });
      out.push({ ...run, text: run.text.slice(from - at, to - at), chain: open });
      from = to;
    }
    at = end;
  }
  return out;
}

test('the sweep nests random underlines as the cut-by-cut splitter did', () => {
  let seed = 7;
  const rand = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  for (let round = 0; round < 500; round++) {
    const runs = Array.from({ length: 1 + rand(5) }, (_, i) => ({
      key: `k${i}`,
      text: 'x'.repeat(1 + rand(6)),
    }));
    const length = runs.reduce((n, r) => n + r.text.length, 0);
    const under = Array.from({ length: rand(7) }, () => {
      const a = rand(length + 4) - 2;
      return { a, b: a + 1 + rand(length) };
    });
    const fast = underlinePieces(runs, under);
    const slow = slowPieces(runs, under);
    expect(
      fast.map((p) => [p.key, p.text, p.chain.map((c) => [c.id, under.indexOf(c.u)])]),
    ).toEqual(slow.map((p) => [p.key, p.text, p.chain.map((c) => [c.id, under.indexOf(c.u)])]));
  }
});

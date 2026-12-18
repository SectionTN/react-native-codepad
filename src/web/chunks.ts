// Longest text node a line holds: WebKit spends time on a Range in proportion to its node's length.
export const TEXT_CHUNK = 4096;
// How far before the limit a split looks for a space or punctuation, so a word is not cut in two.
const LOOK_BACK = 256;

function isBreak(code: number): boolean {
  return (
    code === 9 ||
    (code >= 32 && code <= 47) ||
    (code >= 58 && code <= 64) ||
    (code >= 91 && code <= 96) ||
    (code >= 123 && code <= 126)
  );
}

// The offsets where a run splits, each after a break character when one is close enough to the limit.
export function chunkBreaks(text: string, limit: number): number[] {
  // A split backs off a surrogate pair by one unit, which a limit under 2 could never get past.
  if (!(limit >= 2)) throw new RangeError(`chunk limit must be at least 2, got ${limit}`);
  const out: number[] = [];
  let start = 0;
  while (text.length - start > limit) {
    const cut = start + limit;
    let split = -1;
    for (let i = cut; i > Math.max(start, cut - LOOK_BACK); i--) {
      if (isBreak(text.charCodeAt(i - 1))) {
        split = i;
        break;
      }
    }
    if (split < 0) {
      const last = text.charCodeAt(cut - 1);
      split = last >= 0xd800 && last <= 0xdbff ? cut - 1 : cut;
    }
    out.push(split);
    start = split;
  }
  return out;
}

// The run cut at its chunk breaks.
export function chunksOf(text: string): string[] {
  if (text.length <= TEXT_CHUNK) return [text];
  const parts: string[] = [];
  let at = 0;
  for (const split of chunkBreaks(text, TEXT_CHUNK)) {
    parts.push(text.slice(at, split));
    at = split;
  }
  parts.push(text.slice(at));
  return parts;
}

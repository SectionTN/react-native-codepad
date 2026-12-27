import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { type PopupColors, popupColors } from '../completionStyle';
import { COMPLETION_KINDS } from '../completions';
import { githubDark } from '../themes/githubDark';
import { githubLight } from '../themes/githubLight';
import { oneDark } from '../themes/oneDark';
import type { CompletionKind, Theme } from '../types';

const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
beforeEach(() => {
  warn.mockClear();
});

type Channels = [number, number, number, number];

// Written apart from the code under test, so a mistake in its color math shows here.
function channels(hex: string): Channels {
  expect(hex).toMatch(/^#(?:[0-9a-f]{2}){3,4}$/);
  const [r = 0, g = 0, b = 0, a = 255] = (hex.slice(1).match(/../g) ?? []).map((v) =>
    Number.parseInt(v, 16),
  );
  return [r, g, b, a / 255];
}
const onto = (top: string, ground: string): Channels => {
  const [t, g] = [channels(top), channels(ground)];
  // Whole channels, as on a screen.
  const at = (i: 0 | 1 | 2) => Math.round(t[i] * t[3] + g[i] * (1 - t[3]));
  return [at(0), at(1), at(2), 1];
};
function luminance([r, g, b]: Channels): number {
  const [x = 0, y = 0, z = 0] = [r, g, b].map((v) =>
    v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * x + 0.7152 * y + 0.0722 * z;
}
function contrast(a: string | Channels, b: string | Channels): number {
  const [low = 0, high = 0] = [a, b]
    .map((c) => luminance(typeof c === 'string' ? channels(c) : c))
    .sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

const withPopup = (theme: Theme, popup: PopupColors) => popupColors({ ...theme, popup });
const badge = (colors: ReturnType<typeof popupColors>, kind: CompletionKind) => {
  const found = colors.badges[COMPLETION_KINDS.indexOf(kind)];
  if (!found) throw new Error(`no badge for ${kind}`);
  return found;
};

// Every rule that makes a list readable, whatever the theme.
function expectReadable(colors: ReturnType<typeof popupColors>): void {
  const { background, selected } = colors;
  expect(contrast(selected, background)).toBeGreaterThanOrEqual(1.2);
  expect(contrast(colors.foreground, background)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(colors.detail, background)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(colors.match, background)).toBeGreaterThanOrEqual(3);
  for (const { color, fill } of colors.badges)
    expect(contrast(color, onto(fill, background))).toBeGreaterThanOrEqual(3);
  expectReadableSelected(colors);
}

function expectReadableSelected(colors: ReturnType<typeof popupColors>): void {
  const { selected } = colors;
  expect(contrast(colors.selectedForeground, selected)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(colors.selectedDetail, selected)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(colors.selectedMatch, selected)).toBeGreaterThanOrEqual(3);
  for (const { selectedColor, fill } of colors.badges)
    expect(contrast(selectedColor, onto(fill, selected))).toBeGreaterThanOrEqual(3);
}

describe('popupColors', () => {
  const bundled: [string, Theme, Record<string, string>][] = [
    [
      'githubLight',
      githubLight,
      {
        background: '#f6f6f6',
        foreground: '#1f2328',
        border: '#d8d8d9',
        selected: '#c7daf0',
        selectedForeground: '#1f2328',
        match: '#8250df',
        selectedMatch: '#8250df',
      },
    ],
    [
      'githubDark',
      githubDark,
      {
        background: '#161a20',
        foreground: '#e6edf3',
        border: '#33383e',
        selected: '#244778',
        selectedForeground: '#e6edf3',
        match: '#d2a8ff',
        selectedMatch: '#d2a8ff',
      },
    ],
    [
      'oneDark',
      oneDark,
      {
        background: '#2d313a',
        foreground: '#abb2bf',
        border: '#3f434d',
        selected: '#3e4451',
        selectedForeground: '#abb2bf',
        match: '#61afef',
        selectedMatch: '#61afef',
      },
    ],
  ];

  it.each(bundled)('gives %s a list of its own colors that can be read', (_name, theme, colors) => {
    const popup = popupColors(theme);
    expect(popup).toMatchObject(colors);
    expectReadable(popup);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(bundled)('keeps the details of %s quieter than the names', (_name, theme) => {
    const { background, detail, foreground } = popupColors(theme);
    expect(contrast(detail, background)).toBeLessThan(contrast(foreground, background) - 1);
    // Moved no further than it has to be.
    expect(contrast(detail, background)).toBeLessThan(4.6);
  });

  it('leaves a gutter color that can be read alone', () => {
    const { detail, selectedDetail } = popupColors({ ...githubDark, gutterForeground: '#b0b8c0' });
    expect([detail, selectedDetail]).toEqual(['#b0b8c0', '#b0b8c0']);
  });

  it('stops at the names color for details when a theme has less contrast than that', () => {
    const faint = { ...githubLight, background: '#fdf6e3', foreground: '#657b83' };
    const { detail, selectedDetail, foreground } = popupColors(faint);
    expect(foreground).toBe('#657b83');
    expect([detail, selectedDetail]).toEqual([foreground, foreground]);
  });

  it.each([
    ['its function color', { function: '#0550ae' }, '#0550ae'],
    ['its cursor without a function color', { keyword: '#cf222e' }, '#aa00aa'],
    ['its cursor when the function color is no color', { function: 'purple' }, '#aa00aa'],
    ['its names color when the function color is too faint', { function: '#c9b8ee' }, '#1f2328'],
  ])('shows the typed letters of a theme in %s', (_name, tokens, match) => {
    const theme = { ...githubLight, cursor: '#aa00aa', tokens } as Theme;
    expect(popupColors(theme).match).toBe(match);
  });

  it('gives up the color of the typed letters on the selected row only, when that row hides them', () => {
    const theme = { ...githubLight, tokens: { function: '#5588dd' } };
    const { background, selected, match, selectedMatch, foreground } = popupColors(theme);
    expect(contrast('#5588dd', background)).toBeGreaterThan(3);
    expect(contrast('#5588dd', selected)).toBeLessThan(3);
    expect([match, selectedMatch]).toEqual(['#5588dd', foreground]);
  });

  it('writes in white on a strong row a light theme gives its popup, and leaves the others alone', () => {
    const plain = popupColors(githubLight);
    const popup = withPopup(githubLight, { selected: '#0550ae' });
    expect(popup).toMatchObject({
      selected: '#0550ae',
      foreground: plain.foreground,
      detail: plain.detail,
      match: plain.match,
      selectedForeground: '#ffffff',
      selectedMatch: '#ffffff',
    });
    expect(popup.badges.map(({ color }) => color)).toEqual(plain.badges.map(({ color }) => color));
    expect(badge(popup, 'variable').selectedColor).toBe('#ffffff');
    expectReadable(popup);
  });

  it('writes in black or white on a row neither color of the theme can be read on', () => {
    const red = { ...githubLight, background: '#ff9999', foreground: '#661111' };
    expect(withPopup(red, { selected: '#a85050' }).selectedForeground).toBe('#ffffff');
  });

  it('takes the names color a theme gives the selected row as it is', () => {
    const popup = withPopup(githubLight, { selected: '#0550ae', selectedForeground: '#336699' });
    expect(popup.selectedForeground).toBe('#336699');
    expect(popup.foreground).toBe('#1f2328');
  });

  it('draws typed letters that have the color of the names in that of the selected row too', () => {
    const faint = { ...githubLight, tokens: { function: '#c9b8ee' } };
    const popup = withPopup(faint, { selectedForeground: '#0550ae' });
    expect([popup.match, popup.selectedMatch]).toEqual([popup.foreground, '#0550ae']);
  });

  it('keeps a given detail and match on the selected row while they reach 3 there', () => {
    const given = { detail: '#8899aa', match: '#66aaff' };
    const { selected, ...popup } = withPopup(githubDark, given);
    expect(popup).toMatchObject({ selectedDetail: given.detail, selectedMatch: given.match });
    expect(contrast(given.detail, selected)).toBeLessThan(4.5);
    const strong = withPopup(githubDark, { ...given, selected: '#7788bb' });
    expect(strong).toMatchObject(given);
    expect(strong.selectedMatch).toBe(strong.selectedForeground);
    expect(contrast(strong.selectedDetail, '#7788bb')).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ['too close to the background', '#0969da08'],
    ['invisible', '#0000'],
    ['so strong that names are hard to read on it', '#0a50c0'],
  ])('replaces a selection that is %s', (_name, selection) => {
    const popup = popupColors({ ...githubLight, selection });
    const [r, g, b] = channels(popup.selected);
    // Gray as the names are, so nothing of the blue is left.
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(4);
    expectReadable(popup);
  });

  it('keeps the selection of a soft theme, whose names never reach the contrast of small text', () => {
    const soft = { ...githubLight, background: '#fdf6e3', foreground: '#657b83' };
    const { background, foreground, selected } = popupColors({ ...soft, selection: '#d3dde6' });
    expect(selected).toBe('#d3dde6');
    expect(contrast(foreground, background)).toBeLessThan(4.5);
    expect(contrast(foreground, selected)).toBeGreaterThan(3);
  });

  it('makes the replaced row stronger than 10 percent when that is not enough to see it', () => {
    const faint = { ...githubLight, foreground: '#657b83', selection: '#0000' };
    const { background, selected } = popupColors(faint);
    expect(contrast(selected, background)).toBeGreaterThanOrEqual(1.2);
    expect(contrast(selected, background)).toBeLessThan(1.25);
  });

  it.each([
    ['#rgba', '#06d3', '#c5d9f1'],
    ['#rrggbbaa', '#0066dd33', '#c5d9f1'],
    ['rgba()', 'rgba(0, 102, 221, 0.2)', '#c5d9f1'],
    ['#rgb', '#bdf', '#bbddff'],
  ])('lays a selection in %s over the background', (_name, selection, selected) => {
    expect(popupColors({ ...githubLight, selection }).selected).toBe(selected);
  });

  it('takes a named color for no color, as the rest of the theme does', () => {
    const named = popupColors({ ...githubLight, selection: 'gold', gutterForeground: 'gray' });
    expect(named).toEqual(popupColors(githubLight));
  });

  it.each([
    ['dark', githubDark, '#000000'],
    ['light', githubLight, '#ffffff'],
  ])('is opaque and readable for a %s theme with a clear background', (_name, theme, page) => {
    const popup = popupColors({ ...theme, background: 'rgba(0,0,0,0)' });
    expect(popup).toEqual(popupColors({ ...theme, background: page }));
    for (const color of [popup.background, popup.border, popup.selected])
      expect(color).toHaveLength(7);
    expectReadable(popup);
  });

  it('keeps every color a theme gives its popup, and fits the others to them', () => {
    const given = {
      background: '#222222',
      foreground: '#eeeeee',
      detail: '#999999',
      border: '#444444',
      selected: '#334455',
      match: '#ffcc00',
    };
    const popup = withPopup(githubLight, given);
    expect(popup).toMatchObject({ ...given, selectedDetail: '#999999', selectedMatch: '#ffcc00' });
    for (const { color, fill } of popup.badges)
      expect(contrast(color, onto(fill, given.background))).toBeGreaterThanOrEqual(3);
  });

  it('never moves what a theme gives for normal rows, however faint', () => {
    const faint = { foreground: '#bbbbbb', detail: '#dddddd', match: '#ffee66' };
    const popup = withPopup(githubLight, faint);
    expect(popup).toMatchObject(faint);
    expectReadableSelected(popup);
  });

  it.each([
    ['a dark one in a light theme', githubLight, '#101418', '#ffffff'],
    ['a light one in a dark theme', githubDark, '#ffffff', '#0d1117'],
    ['one the theme can write on', githubLight, '#ffeecc', '#1f2328'],
    ['its own again', githubDark, '#0d1117', '#e6edf3'],
  ])(
    'is readable when only the background of the popup is given, %s',
    (_name, theme, background, foreground) => {
      const popup = withPopup(theme, { background });
      expect(popup).toMatchObject({ background, foreground });
      expectReadable(popup);
    },
  );

  it.each([
    ['Solarized Light', '#fdf6e3', '#657b83'],
    ['Solarized Dark', '#002b36', '#839496'],
  ])('keeps the text of %s on a popup of its own background', (_name, background, foreground) => {
    const soft = { ...githubLight, background, foreground };
    const popup = withPopup(soft, { background });
    expect(contrast(foreground, background)).toBeLessThan(4.8);
    expect([popup.foreground, popup.selectedForeground]).toEqual([foreground, foreground]);
  });

  it('writes in another color only on a popup where the text misses 3', () => {
    expect(withPopup(githubDark, { background: '#777777' }).foreground).toBe('#e6edf3');
    expect(withPopup(githubDark, { background: '#999999' }).foreground).toBe('#0d1117');
    const red = { ...githubLight, background: '#ff9999', foreground: '#661111' };
    expect(withPopup(red, { background: '#a85050' }).foreground).toBe('#ffffff');
  });

  it('is readable when only the selected row is given', () => {
    const popup = withPopup(githubDark, { selected: '#5a4a10' });
    expect(popup.selected).toBe('#5a4a10');
    expectReadable(popup);
  });

  it('works out a popup color that is no color, and warns once', () => {
    const popup = withPopup(githubLight, { detail: 'red', border: '#abc' });
    expect(popup).toEqual({ ...popupColors(githubLight), border: '#aabbcc' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatch(/popup\.detail/);
    withPopup(githubLight, { detail: 'red' });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('gives every kind a badge of the token it belongs to', () => {
    const letters = COMPLETION_KINDS.map((kind) => badge(popupColors(githubDark), kind).letter);
    expect(letters.join(' ')).toBe('f m v c p C T M k s ');
    const { tokens } = githubDark;
    for (const [kind, token] of [
      ['function', 'function'],
      ['method', 'function.method'],
      ['constant', 'constant'],
      ['property', 'property'],
      ['class', 'type'],
      ['type', 'type'],
      ['module', 'module'],
      ['keyword', 'keyword'],
    ] as const)
      expect(badge(popupColors(githubDark), kind).color).toBe(tokens[token]);
  });

  it('gives a name of the file a quiet badge, without a letter or a square', () => {
    const popup = popupColors(oneDark);
    const { letter, color, selectedColor, fill } = badge(popup, 'text');
    expect(letter).toBe('');
    expect([color, selectedColor]).toEqual([popup.detail, popup.selectedDetail]);
    expect(channels(fill)[3]).toBe(0);
    expect(contrast(color, popup.background)).toBeLessThan(
      contrast(popup.foreground, popup.background) - 1,
    );
  });

  it('draws a badge in the names color of the popup when its token has the color of plain text', () => {
    const popup = withPopup(githubLight, { background: '#101418' });
    expect(badge(popup, 'variable').color).toBe('#ffffff');
  });

  it('keeps the hue of a letter that has to stand out more', () => {
    const { color, selectedColor } = badge(popupColors(oneDark), 'property');
    expect(color).toBe('#e06c75');
    expect(selectedColor).not.toBe(color);
    const [r, g, b] = channels(selectedColor);
    expect(r - Math.max(g, b)).toBeGreaterThan(80);
  });

  it('draws badges in the names color for a theme without tokens', () => {
    const popup = popupColors({ ...githubDark, tokens: {} });
    expect(badge(popup, 'keyword').color).toBe(popup.foreground);
    expectReadable(popup);
    const none = { ...githubDark, tokens: undefined } as unknown as Theme;
    expect(popupColors(none)).toEqual(popup);
  });
});

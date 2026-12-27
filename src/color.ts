/** Red, green and blue from 0 to 255, alpha from 0 to 1. */
export type Color = readonly [number, number, number, number];

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([0-9.]+)\s*)?\)$/;

/** The formats native accepts, #rgb, #rgba, #rrggbb, #rrggbbaa, rgb() and rgba(). Null for anything else. */
export function parseColor(value: unknown): Color | null {
  const v = typeof value === 'string' ? value.trim() : '';
  if (HEX.test(v)) {
    const digits = v.length < 6 ? v.slice(1).replace(/./g, '$&$&') : v.slice(1);
    const at = (i: number) => Number.parseInt(digits.slice(i, i + 2), 16);
    return [at(0), at(2), at(4), digits.length === 8 ? at(6) / 255 : 1];
  }
  const [match, r, g, b, a = '1'] = RGB.exec(v) ?? [];
  if (match === undefined || Number.isNaN(Number(a))) return null;
  const channel = (text = '') => Math.min(Number(text), 255);
  return [channel(r), channel(g), channel(b), Math.min(Number(a), 1)];
}

const hex = (value: number) => Math.round(value).toString(16).padStart(2, '0');

/** #rrggbb, or #rrggbbaa for a color with an alpha. */
export function toHex([r, g, b, a]: Color): string {
  return `#${hex(r)}${hex(g)}${hex(b)}${a < 1 ? hex(a * 255) : ''}`;
}

/** The opaque color of share of top over ground, in whole channels as a screen shows it. */
export function mix(ground: Color, top: Color, share: number): Color {
  const at = (i: 0 | 1 | 2) => Math.round(ground[i] + (top[i] - ground[i]) * share);
  return [at(0), at(1), at(2), 1];
}

export const over = (top: Color, ground: Color): Color => mix(ground, top, top[3]);

// The relative luminance of WCAG, in linear light.
function luminance([r, g, b]: Color): number {
  const linear = (value: number) => {
    const v = value / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** The contrast of WCAG between two opaque colors, from 1 to 21. */
export function contrast(a: Color, b: Color): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

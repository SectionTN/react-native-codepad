import { type Color, contrast, mix, over, parseColor, toHex } from './color';
import { COMPLETION_KINDS, warn } from './completions';
import type { NativeKindBadge, NativePopupColors } from './specs/CodeEditorView.nitro';
import { githubLight } from './themes/githubLight';
import type { CompletionKind, CompletionOptions, Theme } from './types';

/** auto: a strip of chips above the on-screen keyboard, a popup at the word otherwise. none: your app draws the list from onCompletionsChange. */
export type CompletionDisplay = 'auto' | 'popup' | 'strip' | 'none';

/** The texts of the list, English by default. */
export interface CompletionLabels {
  /** The row of a list opened by hand while the provider still works. */
  loading?: string;
  /** The row of a list opened by hand that found nothing. */
  empty?: string;
  /** What a screen reader says when the list opens. Called for 1 to 100, and a longer list puts its number in place of the 100. A function defined outside the component is called least. */
  count?: (n: number) => string;
  /** What a screen reader says for the kind of a row, such as function. Text says nothing by default, as most names of a file have that kind. */
  kinds?: Partial<Record<CompletionKind, string>>;
  /** The chip on the keyboard that goes to the next placeholder of a suggestion, Next by default. */
  next?: string;
  /** The same chip at the last placeholder, where it ends the snippet. Done by default. */
  done?: string;
}

/** Colors of the suggestion list. Each one that is missing comes from the theme's other colors. */
export interface PopupColors {
  background?: string;
  foreground?: string;
  /** The names on the highlighted row, the foreground while it can be read there. */
  selectedForeground?: string;
  /** The note at the end of a row. */
  detail?: string;
  border?: string;
  /** The highlighted row. */
  selected?: string;
  /** The typed letters in a label, in bold. The highlighted row draws them in the color of its names when this one is hard to read there. */
  match?: string;
}

/** CompletionOptions with what a drawn list adds to it. */
export type StyledCompletionOptions = Omit<CompletionOptions, 'display'> & {
  display?: CompletionDisplay;
  labels?: CompletionLabels;
};

/** A Theme with what a drawn list adds to it. */
export type StyledTheme = Theme & { popup?: PopupColors };

const BLACK: Color = [0, 0, 0, 1];
const WHITE: Color = [255, 255, 255, 1];
// The contrasts of WCAG for small text, and for shapes and large text.
const TEXT_CONTRAST = 4.5;
const SHAPE_CONTRAST = 3;
// Under this a name gets another color. Soft themes have their own text between it and 4.5.
const NAME_CONTRAST = 3;
// How much the highlighted row has to stand out from the others.
const ROW_CONTRAST = 1.2;
// 16 percent, as the two hex digits of an alpha say it.
const BADGE_FILL = 0x29 / 255;

// The letter of each kind, and the tokens its color comes from, the first one a theme has.
const BADGES: Record<CompletionKind, { letter: string; tokens: string[] }> = {
  function: { letter: 'f', tokens: ['function'] },
  method: { letter: 'm', tokens: ['function.method', 'function'] },
  variable: { letter: 'v', tokens: ['variable'] },
  constant: { letter: 'c', tokens: ['constant'] },
  property: { letter: 'p', tokens: ['property', 'variable.member'] },
  class: { letter: 'C', tokens: ['type'] },
  type: { letter: 'T', tokens: ['type'] },
  module: { letter: 'M', tokens: ['module', 'type'] },
  keyword: { letter: 'k', tokens: ['keyword'] },
  snippet: { letter: 's', tokens: ['string'] },
  // Most names of a file have this kind, and a column of one colored letter says nothing.
  text: { letter: '', tokens: [] },
};

// color moved toward target by the fewest percents that pass, at least from. The target when none does.
function moveUntil(
  color: Color,
  target: Color,
  passes: (moved: Color) => boolean,
  from = 0,
): Color {
  const at = (percent: number) => mix(color, target, percent / 100);
  if (passes(at(from))) return at(from);
  // Contrast only grows from the first percent that passes, so halving finds it.
  let fails = from;
  let works = 100;
  while (works - fails > 1) {
    const middle = Math.floor((fails + works) / 2);
    if (passes(at(middle))) works = middle;
    else fails = middle;
  }
  return at(works);
}

const readableOn = (least: number, ground: Color) => (color: Color) =>
  contrast(color, ground) >= least;

const isDark = (ground: Color) => contrast(WHITE, ground) > contrast(BLACK, ground);
const strongOn = (ground: Color) => (isDark(ground) ? WHITE : BLACK);

/** Every color of the suggestion list, worked out here so that the three platforms draw the same. */
export function popupColors(theme: StyledTheme): NativePopupColors {
  const themed = (key: Exclude<keyof Theme, 'tokens'>): Color =>
    parseColor(theme[key]) ?? (parseColor(githubLight[key]) as Color);
  const token = (...names: string[]): Color | null => {
    for (const name of names) {
      const style = theme.tokens?.[name];
      const color = parseColor(typeof style === 'object' ? style?.color : style);
      if (color) return color;
    }
    return null;
  };
  const given = (key: keyof PopupColors, ground: Color): Color | null => {
    const value = theme.popup?.[key];
    if (value === undefined || value === null) return null;
    const color = parseColor(value);
    if (!color) warn(`popup.${key} has to be a color such as #rrggbb or rgba(), it was left out.`);
    return color && over(color, ground);
  };

  // The list stands on code, so a clear background gets the page its text was made for.
  const text = themed('foreground');
  const page = over(themed('background'), isDark(text) ? WHITE : BLACK);
  const ownBackground = given('background', page);
  const background = ownBackground ?? mix(page, over(text, page), 0.04);

  // The theme chose its text for its own background only, so another row can need the page's color.
  const namesOn = (row: Color, own: Color): Color =>
    [own, page].find(readableOn(NAME_CONTRAST, row)) ?? strongOn(row);
  const names = over(text, background);
  const foreground =
    given('foreground', background) ?? (ownBackground ? namesOn(background, names) : names);

  const selection = over(themed('selection'), background);
  const gray = moveUntil(
    background,
    foreground,
    (row) => contrast(row, background) >= ROW_CONTRAST,
    10,
  );
  // Names have to stand out from a row made for selected code.
  const works =
    contrast(selection, background) >= ROW_CONTRAST &&
    contrast(foreground, selection) >= NAME_CONTRAST;
  const selected = given('selected', background) ?? (works ? selection : gray);
  const selectedForeground = given('selectedForeground', selected) ?? namesOn(selected, foreground);

  const quietOn = (row: Color, target: Color) =>
    moveUntil(over(themed('gutterForeground'), row), target, readableOn(TEXT_CONTRAST, row));
  const detail = given('detail', background) ?? quietOn(background, foreground);
  const ownDetail = given('detail', selected);
  const selectedDetail = !ownDetail
    ? quietOn(selected, selectedForeground)
    : contrast(ownDetail, selected) >= SHAPE_CONTRAST
      ? ownDetail
      : moveUntil(ownDetail, selectedForeground, readableOn(TEXT_CONTRAST, selected));

  const colored = over(token('function') ?? themed('cursor'), background);
  const match =
    given('match', background) ??
    (contrast(colored, background) >= SHAPE_CONTRAST ? colored : foreground);
  // Letters in the color of the names follow the names.
  const kept =
    toHex(match) === toHex(foreground) ? selectedForeground : (given('match', selected) ?? match);
  const selectedMatch = contrast(kept, selected) >= SHAPE_CONTRAST ? kept : selectedForeground;

  const badge = (kind: CompletionKind): NativeKindBadge => {
    const { letter, tokens } = BADGES[kind];
    if (!letter) {
      const fill: Color = [background[0], background[1], background[2], 0];
      return {
        letter,
        color: toHex(detail),
        selectedColor: toHex(selectedDetail),
        fill: toHex(fill),
      };
    }
    const named = token(...tokens);
    // A token in the color of plain text follows the names.
    const own = named && toHex(named) !== toHex(text) ? named : null;
    const [r, g, b] = own ? over(own, background) : foreground;
    const fill: Color = [r, g, b, BADGE_FILL];
    // Toward black or white and not the names, which would turn the letters of a soft theme gray.
    const letterOn = (row: Color, plain: Color) => {
      const square = over(fill, row);
      const start = own ? over(own, row) : plain;
      return toHex(moveUntil(start, strongOn(square), readableOn(SHAPE_CONTRAST, square)));
    };
    return {
      letter,
      color: letterOn(background, foreground),
      selectedColor: letterOn(selected, selectedForeground),
      fill: toHex(fill),
    };
  };

  return {
    background: toHex(background),
    foreground: toHex(foreground),
    selectedForeground: toHex(selectedForeground),
    detail: toHex(detail),
    selectedDetail: toHex(selectedDetail),
    border: toHex(given('border', background) ?? mix(background, foreground, 0.14)),
    selected: toHex(selected),
    match: toHex(match),
    selectedMatch: toHex(selectedMatch),
    badges: COMPLETION_KINDS.map(badge),
  };
}

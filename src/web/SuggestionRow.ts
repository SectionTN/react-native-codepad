/// <reference lib="dom" />
import type { NativeCompletionLabels, NativePopupColors } from '../specs/CodeEditorView.nitro';
import type { CompletionRow } from './core/Completions';
import { div, put } from './dom';
import {
  badgeFor,
  labelParts,
  rowName,
  type SuggestionStyle,
  SYSTEM_FONT,
} from './suggestionStyle';

// The colors and the texts of the list, and whether the system puts its own few colors in their place.
export type SuggestionLook = {
  colors: NativePopupColors;
  labels: NativeCompletionLabels;
  forced: boolean;
};

// What a row is in the list, as its place, its highlight and a press on it say it.
export type RowPlace = { index: number; count: number; selected: boolean; pressed: boolean };

export const CHIP_HEIGHT = 32;

// Without events of its own, so that the row is what a pointer goes down on, whatever is written into it since.
const PART = 'pointer-events:none;';
const CLIP = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';

function attribute(el: HTMLElement, name: string, value: string): void {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

// One item as drawn: a row of the popup, or a chip of the strip. It is used again for another item at its place.
export class SuggestionRow {
  readonly el: HTMLDivElement;
  // The item's id in the core.
  id = -1;
  private readonly badge: HTMLDivElement;
  private readonly label = div(`flex:0 0 auto;unicode-bidi:plaintext;${PART}${CLIP}`);
  // A chip has none.
  private readonly detail: HTMLDivElement | null;
  private text = '';
  private look: SuggestionLook | null = null;
  private selected = false;
  private pressed = false;
  private row: CompletionRow | null = null;

  constructor(
    style: SuggestionStyle,
    private readonly chip: boolean,
  ) {
    const { family, labelSize, smallSize, badge } = style;
    // The label's line fills the row, and the detail stands on its baseline.
    const line = chip ? CHIP_HEIGHT - 2 : style.rowHeight;
    this.el = div(
      `position:absolute;display:flex;align-items:baseline;overflow:hidden;cursor:pointer;${
        chip
          ? 'border:1px solid;border-radius:9px;padding-right:12px;'
          : 'left:0;width:100%;padding:0 10px 0 6px;'
      }height:${chip ? CHIP_HEIGHT : line}px;`,
    );
    const gap = chip ? 5 : 8;
    this.badge = div(
      `${PART}flex:none;align-self:center;display:flex;align-items:center;justify-content:center;width:${badge}px;height:${badge}px;` +
        `margin-right:${gap}px;border-radius:6px;font:600 ${smallSize}px ${SYSTEM_FONT};`,
    );
    this.badge.dataset.badge = '';
    this.label.dataset.label = '';
    this.label.style.font = `${labelSize}px / ${line}px ${family}`;
    this.label.style.maxWidth = chip ? '100%' : `calc(100% - ${badge + gap}px)`;
    this.el.setAttribute('role', 'option');
    this.el.append(this.badge, this.label);
    this.detail = chip
      ? null
      : div(
          `flex:1 1 0;min-width:0;margin-left:16px;text-align:right;font:${smallSize}px ${SYSTEM_FONT};${PART}${CLIP}`,
        );
    if (this.detail) {
      this.detail.dataset.detail = '';
      this.el.append(this.detail);
    }
  }

  // Writes only what differs from what is drawn here. name is the id the textarea finds the element by.
  show(row: CompletionRow, place: RowPlace, look: SuggestionLook, name: string): void {
    const { el } = this;
    this.id = row.id;
    this.row = row;
    const spoken = rowName(row, look.labels);
    const text = [row.kind, row.label, row.detail, row.matched.join(), spoken].join('\n');
    const other = text !== this.text;
    if (other) {
      this.text = text;
      this.write(row);
      attribute(el, 'aria-label', spoken);
    }
    const { selected, pressed } = place;
    if (other || look !== this.look || selected !== this.selected || pressed !== this.pressed) {
      this.look = look;
      this.selected = selected;
      this.pressed = pressed;
      this.paint();
    }
    if (el.id !== name) el.id = name;
    attribute(el, 'data-suggestion', String(place.index));
    attribute(el, 'aria-selected', String(place.selected));
    attribute(el, 'aria-posinset', String(place.index + 1));
    attribute(el, 'aria-setsize', String(place.count));
  }

  // Between two draws, since a finger does not wait for one.
  press(on: boolean): void {
    if (on === this.pressed || !this.row) return;
    this.pressed = on;
    this.paint();
  }

  // Out of sight and of the list, but still in the page.
  retire(): void {
    this.el.style.visibility = 'hidden';
    this.el.removeAttribute('id');
    this.el.removeAttribute('data-suggestion');
  }

  private write(row: CompletionRow): void {
    this.label.replaceChildren(
      ...labelParts(row.label, row.matched).map(({ text, matched }) => {
        if (!matched) return text;
        const bold = document.createElement('span');
        bold.style.cssText = 'display:inline;font-weight:700;';
        bold.textContent = text;
        return bold;
      }),
    );
    if (this.detail) {
      put(this.detail, 'text', row.detail);
      put(this.detail, 'display', row.detail ? 'block' : 'none');
    }
  }

  private paint(): void {
    const { colors, forced } = this.look as SuggestionLook;
    const row = this.row as CompletionRow;
    const on = this.selected || this.pressed;
    // The system's colors on the highlighted row only, since it colors the others itself.
    const system = on && forced ? 'HighlightText' : null;
    // The highlight of the popup is behind its rows. A press has a ground of its own.
    const ground = forced ? 'Highlight' : colors.selected;
    put(this.el, 'background', this.pressed ? ground : 'transparent');
    const badge = badgeFor(colors, row.kind);
    put(this.el, 'forced-color-adjust', system ? 'none' : 'auto');
    put(this.label, 'color', system ?? (on ? colors.selectedForeground : colors.foreground));
    const match = system ?? (on ? colors.selectedMatch : colors.match);
    for (const bold of this.label.children) (bold as HTMLElement).style.color = match;
    if (this.detail)
      put(this.detail, 'color', system ?? (on ? colors.selectedDetail : colors.detail));
    if (this.chip) {
      put(this.el, 'border-color', colors.border);
      put(this.el, 'padding-left', badge.letter ? '5px' : '11px');
      put(this.badge, 'display', badge.letter ? 'flex' : 'none');
      if (!badge.letter) return;
    }
    const color = system ?? (on ? badge.selectedColor : badge.color);
    put(this.badge, 'color', color);
    put(this.badge, 'background', system ? 'transparent' : badge.fill);
    if (badge.letter) {
      put(this.badge, 'text', badge.letter);
      return;
    }
    // A plain name has a dot, so that its label still stands in line with the others.
    put(this.badge, 'text', '');
    const dot = div(`width:5px;height:5px;border-radius:50%;background:${color};`);
    this.badge.replaceChildren(dot);
  }

  // The room a chip takes with its label, its badge and its edges.
  static chipWidth(row: CompletionRow, label: number, look: SuggestionLook, badge: number): number {
    return label + 14 + (badgeFor(look.colors, row.kind).letter ? 5 + badge + 5 : 11);
  }
}

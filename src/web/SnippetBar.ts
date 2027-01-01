/// <reference lib="dom" />
import type { NativePopupColors } from '../specs/CodeEditorView.nitro';
import { div, put } from './dom';
import type { Box } from './input/PointerHost';
import { StripFrame } from './StripFrame';
import { CHIP_HEIGHT } from './SuggestionRow';
import { CHIP_TOP, EDGE, MIN_CHIP } from './SuggestionStrip';
import { hideLayer, makeLayer, placeOfLayers, raiseLayer } from './suggestionLayer';
import { SYSTEM_FONT } from './suggestionStyle';

// How the chip looks in one frame.
export type ChipLook = { text: string; colors: NativePopupColors; size: number };

// The strip with one chip, which goes to the next placeholder of a suggestion while a keyboard is on the screen.
export class SnippetBar {
  private readonly host = makeLayer();
  private readonly chip = div(
    `position:absolute;top:${CHIP_TOP - 1}px;height:${CHIP_HEIGHT}px;min-width:${MIN_CHIP}px;padding:0 14px;` +
      'border:1px solid;border-radius:9px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' +
      'text-align:center;cursor:pointer;touch-action:none;',
  );
  private readonly frame = new StripFrame(this.chip);
  private phase: 'shown' | 'closing' | 'gone' = 'gone';
  private look: ChipLook | null = null;
  private pressed = false;
  // Whether the press under way began here, and not on a list that stood in this place.
  private began = false;

  // clicked: with the event, which has no pointer when a screen reader made it.
  constructor(
    private readonly editor: HTMLElement,
    clicked: (e: MouseEvent) => void,
  ) {
    this.host.dataset.codepadSnippet = '';
    this.chip.setAttribute('role', 'button');
    this.host.append(this.frame.el);
    this.chip.addEventListener('pointerdown', () => {
      this.began = true;
      this.press(true);
    });
    for (const end of ['pointerup', 'pointercancel', 'pointerleave'])
      this.chip.addEventListener(end, () => this.press(false));
    this.chip.addEventListener('click', (e) => {
      const own = this.began || e.detail === 0;
      this.began = false;
      // Not while it slides out, when there is nothing left to go to.
      if (own && this.phase === 'shown') clicked(e);
    });
  }

  get onScreen(): boolean {
    return this.phase !== 'gone';
  }

  // Once per frame. enters: with a slide, when nothing stood in its place. safe: what a notch takes at the sides.
  show(look: ChipLook, free: Box, safe: { left: number; right: number }, enters: boolean): void {
    const { frame, chip } = this;
    if (this.phase !== 'shown') {
      if (this.phase === 'gone') raiseLayer(this.host, placeOfLayers(this.editor));
      this.phase = 'shown';
      frame.open(enters);
    }
    frame.place(free);
    frame.paint(look.colors);
    this.look = look;
    put(chip, 'left', `${EDGE + safe.left}px`);
    put(chip, 'max-width', `${free.right - free.left - 2 * EDGE - safe.left - safe.right}px`);
    put(chip, 'font', `${look.size}px / ${CHIP_HEIGHT - 2}px ${SYSTEM_FONT}`);
    put(chip, 'text', look.text);
    this.paint();
  }

  // Slides out.
  leave(): void {
    if (this.phase !== 'shown') return;
    this.phase = 'closing';
    this.press(false);
    this.frame.close(() => this.vanish());
  }

  // Off the screen at once.
  vanish(): void {
    if (this.phase === 'gone') return;
    this.phase = 'gone';
    this.pressed = false;
    this.began = false;
    this.frame.stop();
    hideLayer(this.host);
  }

  destroy(): void {
    this.vanish();
    this.host.remove();
  }

  private press(on: boolean): void {
    this.pressed = on && this.phase === 'shown';
    this.paint();
  }

  private paint(): void {
    if (!this.look) return;
    const { colors } = this.look;
    put(this.chip, 'border-color', colors.border);
    put(this.chip, 'color', this.pressed ? colors.selectedForeground : colors.foreground);
    put(this.chip, 'background', this.pressed ? colors.selected : 'transparent');
  }
}

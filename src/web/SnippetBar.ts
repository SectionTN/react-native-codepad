/// <reference lib="dom" />
import type { NativePopupColors } from '../specs/CodeEditorView.nitro';
import { div, put } from './dom';
import type { Box } from './input/PointerHost';
import { StripFrame } from './StripFrame';
import { FINGER_REACH, TAP_MS } from './SuggestionCover';
import { CHIP_HEIGHT } from './SuggestionRow';
import { CHIP_TOP, EDGE, MIN_CHIP } from './SuggestionStrip';
import { hideLayer, makeLayer, placeOfLayers, raiseLayer } from './suggestionLayer';
import { SYSTEM_FONT } from './suggestionStyle';

// How the chip looks in one frame.
export type ChipLook = { text: string; colors: NativePopupColors; size: number };

// What can end a press that began here, wherever it does.
const ENDS = ['pointerup', 'pointercancel', 'pointermove', 'pointerdown'];

// The strip with one chip, which goes to the next placeholder of a suggestion while a keyboard is on the screen.
export class SnippetBar {
  private readonly host = makeLayer();
  private readonly chip = div(
    `position:absolute;top:${CHIP_TOP - 1}px;height:${CHIP_HEIGHT}px;min-width:${MIN_CHIP}px;padding:0 14px;` +
      'border:1px solid;border-radius:9px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' +
      'text-align:center;cursor:pointer;',
  );
  // As wide as the bar, so that a finger beside the chip scrolls no page either.
  private readonly row = div('position:relative;width:100%;height:100%;touch-action:none;');
  private readonly frame = new StripFrame(this.row);
  // Over the place of a press that is still down when the bar is gone.
  private readonly held = div(
    `position:fixed;display:none;width:${FINGER_REACH * 2}px;height:${FINGER_REACH * 2}px;`,
  );
  // covered: only that place is still kept.
  private phase: 'shown' | 'closing' | 'covered' | 'gone' = 'gone';
  private look: ChipLook | null = null;
  private pressed = false;
  // Whether the press under way began here, and not on a list that stood in this place.
  private began = false;
  // Null once the pointer is up and its click is over.
  private press: { pointer: number; x: number; y: number } | null = null;
  private pressEnds: ReturnType<typeof setTimeout> | undefined;
  // The editor is gone, and the layer goes with the end of the press.
  private left = false;
  private readonly onEnd = (e: Event) => {
    const { type, pointerId, pointerType, isPrimary, buttons } = e as PointerEvent;
    const own = pointerId === this.press?.pointer;
    // The first finger of a new touch, so the last one is up, though nobody said so.
    if (type === 'pointerdown' ? own || !isPrimary : !own) return;
    // A move with no button: it came up where the page heard nothing of it.
    if (type === 'pointermove' && (pointerType === 'touch' || buttons !== 0)) return;
    clearTimeout(this.pressEnds);
    // The click of a mouse comes in the same task, that of a finger can come later.
    const later = type === 'pointerup' && pointerType !== 'mouse';
    this.pressEnds = setTimeout(() => this.release(), later ? TAP_MS : 0);
  };

  // clicked: with the event, which has no pointer when a screen reader made it.
  constructor(
    private readonly editor: HTMLElement,
    clicked: (e: MouseEvent) => void,
  ) {
    this.host.dataset.codepadSnippet = '';
    this.chip.setAttribute('role', 'button');
    this.row.append(this.chip);
    this.host.append(this.frame.el, this.held);
    this.host.addEventListener('pointerdown', (e) => this.hold(e));
    this.chip.addEventListener('pointerdown', () => {
      this.began = true;
      this.showPress(true);
    });
    for (const end of ['pointerup', 'pointercancel', 'pointerleave'])
      this.chip.addEventListener(end, () => this.showPress(false));
    this.chip.addEventListener('click', (e) => {
      const own = this.began || e.detail === 0;
      this.began = false;
      // Not while it slides out, when there is nothing left to go to.
      if (own && this.phase === 'shown') clicked(e);
    });
    this.host.addEventListener('click', () => this.release());
  }

  get onScreen(): boolean {
    return this.phase === 'shown' || this.phase === 'closing';
  }

  // Once per frame. enters: with a slide, when nothing stood in its place. safe: what a notch takes at the sides.
  show(look: ChipLook, free: Box, safe: { left: number; right: number }, enters: boolean): void {
    const { frame, chip } = this;
    if (this.phase !== 'shown') {
      if (!this.onScreen) raiseLayer(this.host, placeOfLayers(this.editor));
      put(frame.el, 'display', 'block');
      put(this.held, 'display', 'none');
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
    this.showPress(false);
    this.frame.close(() => this.vanish());
  }

  // Off the screen at once. A press that is still down would go to what is behind, so its place stays until it is over.
  vanish(): void {
    if (!this.onScreen) return;
    const { press, held } = this;
    this.phase = press ? 'covered' : 'gone';
    this.pressed = false;
    this.began = false;
    this.frame.stop();
    put(this.frame.el, 'display', 'none');
    if (!press) {
      hideLayer(this.host);
      return;
    }
    put(held, 'left', `${press.x - FINGER_REACH}px`);
    put(held, 'top', `${press.y - FINGER_REACH}px`);
    put(held, 'display', 'block');
  }

  destroy(): void {
    this.vanish();
    this.left = true;
    if (this.phase === 'gone') this.host.remove();
  }

  private hold(e: PointerEvent): void {
    this.release();
    this.press = { pointer: e.pointerId, x: e.clientX, y: e.clientY };
    for (const type of ENDS) document.addEventListener(type, this.onEnd, true);
  }

  // The press is over.
  private release(): void {
    clearTimeout(this.pressEnds);
    for (const type of ENDS) document.removeEventListener(type, this.onEnd, true);
    this.press = null;
    if (this.phase !== 'covered') return;
    this.phase = 'gone';
    hideLayer(this.host);
    if (this.left) this.host.remove();
  }

  private showPress(on: boolean): void {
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

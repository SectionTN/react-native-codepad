/// <reference lib="dom" />
import type { NativePopupColors } from '../specs/CodeEditorView.nitro';
import { div, put } from './dom';
import type { Box } from './input/PointerHost';
import { Motion } from './suggestionMotion';
import { toPixels } from './suggestionStyle';

export const STRIP_HEIGHT = 42;
const SLIDE_MS = 160;

// What stands on top of the keyboard and slides in from under it: the chips of a list, or the one of a snippet.
export class StripFrame {
  // Cuts what slides, so that the strip never shows over the app's own bar under it.
  readonly el = div(`position:fixed;overflow:hidden;height:${STRIP_HEIGHT}px;`);
  // The line on top is part of the height.
  private readonly slider = div(
    'position:relative;width:100%;height:100%;overflow:hidden;border-top:1px solid;',
  );
  private readonly motion = new Motion(this.slider);

  constructor(content: HTMLElement) {
    this.slider.dataset.panel = '';
    this.slider.append(content);
    this.el.append(this.slider);
  }

  // enters: with the motion of one that was not there.
  open(enters: boolean): void {
    if (enters) this.motion.run({ transform: 'translateY(100%)' }, { transform: 'none' }, SLIDE_MS);
    else this.motion.stop();
  }

  paint({ background, border }: NativePopupColors): void {
    put(this.slider, 'background', background);
    put(this.slider, 'border-color', border);
  }

  // At the bottom of the free area.
  place(free: Box): void {
    put(this.el, 'left', `${free.left}px`);
    put(this.el, 'width', `${free.right - free.left}px`);
    put(this.el, 'top', `${toPixels(free.bottom) - STRIP_HEIGHT}px`);
  }

  close(done: () => void): void {
    this.motion.run({ transform: 'none' }, { transform: 'translateY(100%)' }, SLIDE_MS, done);
  }

  stop(): void {
    this.motion.stop();
  }
}

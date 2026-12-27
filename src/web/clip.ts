/// <reference lib="dom" />
import type { Box } from './input/PointerHost';

// How much larger than laid out an element is drawn, by a transform or a zoom around it.
export function drawnScale(el: HTMLElement, box: DOMRect): number {
  return el.offsetHeight > 0 ? box.height / el.offsetHeight : 1;
}

// The part of view that shows through an element and everything around it, in page points.
export function clippedBy(from: HTMLElement, view: Box): Box {
  let { left, top, right, bottom } = view;
  // What is absolute shows through a static parent, up to the one it is placed in.
  let absolute = false;
  for (let el: HTMLElement | null = from; el && el !== document.body; el = el.parentElement) {
    const { display, overflowX, overflowY, position, transform } = getComputedStyle(el);
    if (display === 'contents') continue;
    if (absolute && position === 'static' && transform === 'none') continue;
    const box = el.getBoundingClientRect();
    const scale = drawnScale(el, box);
    if (overflowX !== 'visible') {
      const start = box.left + el.clientLeft * scale;
      left = Math.max(left, start);
      right = Math.min(right, start + el.clientWidth * scale);
    }
    if (overflowY !== 'visible') {
      const start = box.top + el.clientTop * scale;
      top = Math.max(top, start);
      bottom = Math.min(bottom, start + el.clientHeight * scale);
    }
    // What is around a fixed element, such as a dialog, does not clip it.
    if (position === 'fixed') break;
    absolute = position === 'absolute';
  }
  return { left, top, right, bottom };
}

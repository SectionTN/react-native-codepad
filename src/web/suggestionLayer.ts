/// <reference lib="dom" />
import { div, put } from './dom';
import { keepRules } from './suggestionSheet';

// What a page can listen to for a press beside its dialog, or to keep all outside of the dialog from scrolling.
const KEPT = [
  'pointerdown',
  'pointerup',
  'mousedown',
  'mouseup',
  'touchstart',
  'touchend',
  'click',
  'dblclick',
  'contextmenu',
  'wheel',
  'touchmove',
];

// An element of no size in front of everything on the page, which keeps the presses in it and leaves the focus where it is.
export function makeLayer(): HTMLDivElement {
  const layer = div(
    'position:fixed;left:0;top:0;width:0;height:0;overflow:visible;display:none;direction:ltr;' +
      'z-index:2147483647;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;' +
      '-webkit-tap-highlight-color:transparent;',
  );
  layer.popover = 'manual';
  // WebKit gives no click for a tap whose pointerdown was prevented, so that one is left alone.
  for (const type of ['mousedown', 'contextmenu'])
    layer.addEventListener(type, (e) => e.preventDefault());
  for (const type of KEPT)
    layer.addEventListener(type, (e) => e.stopPropagation(), { passive: true });
  return layer;
}

// The dialog or popover around an editor, outside of which nothing can be clicked.
export function placeOfLayers(editor: HTMLElement): Element {
  return editor.closest('dialog[open], [popover], [aria-modal="true"]') ?? document.body;
}

// Into the top layer. Shown again, it is in front of what opened since.
export function raiseLayer(layer: HTMLDivElement, around: Element): void {
  keepRules();
  if (layer.parentNode !== around) around.append(layer);
  put(layer, 'display', 'block');
  layer.hidePopover?.();
  layer.showPopover?.();
}

export function hideLayer(layer: HTMLDivElement): void {
  put(layer, 'display', 'none');
  if (layer.isConnected) layer.hidePopover?.();
}

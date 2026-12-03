import type { Rect } from '../types';
import type { HandleKind } from './input/GestureMachine';

export type HandleEnds = { insertion?: Rect; start?: Rect; end?: Rect };

const SIZE = 22;
// A finger-sized hit area under the row, centered on the shape, and how far handles reach below it.
export const HANDLE_HEIGHT = 44;
const HIT = HANDLE_HEIGHT;
// Where each shape's tip sits along its width.
const TIP: Record<HandleKind, number> = { insertion: 0.5, start: 1, end: 0 };
const SHAPES: Record<HandleKind, { path: string; height: number }> = {
  insertion: { path: 'M11 0L18.78 7.78A11 11 0 1 1 3.22 7.78Z', height: 27 },
  start: { path: 'M11 0H22V11A11 11 0 1 1 11 0Z', height: SIZE },
  end: { path: 'M0 0H11A11 11 0 1 1 0 11Z', height: SIZE },
};
// Hit testing order when two areas overlap, as SelectionHandles.kt.
const ORDER: HandleKind[] = ['start', 'end', 'insertion'];
const SVG = 'http://www.w3.org/2000/svg';

// The Material teardrop handles, hanging from the row bottom of each selection end in the text layer.
export class Handles {
  private readonly layer = document.createElement('div');
  private readonly els = new Map<HandleKind, { box: HTMLDivElement; path: SVGPathElement }>();
  private readonly written = new Map<HTMLElement, Record<string, string>>();
  private fill = '';

  constructor(parent: HTMLElement) {
    this.layer.style.cssText =
      'position:absolute;left:0;top:0;overflow:hidden;pointer-events:none;z-index:3;display:none;';
    for (const kind of ORDER) {
      const box = document.createElement('div');
      box.dataset.handle = kind;
      box.style.cssText = `position:absolute;width:${HIT}px;height:${HIT}px;touch-action:none;pointer-events:auto;display:none;`;
      const svg = document.createElementNS(SVG, 'svg');
      const shape = SHAPES[kind];
      svg.setAttribute('width', String(SIZE));
      svg.setAttribute('height', String(shape.height));
      svg.setAttribute('viewBox', `0 0 ${SIZE} ${shape.height}`);
      svg.style.cssText = `position:absolute;left:${(HIT - SIZE) / 2}px;top:0;`;
      const path = document.createElementNS(SVG, 'path');
      path.setAttribute('d', shape.path);
      svg.append(path);
      box.append(svg);
      this.layer.append(box);
      this.els.set(kind, { box, path });
    }
    parent.append(this.layer);
  }

  // Shows the handles of the given ends, each a rect of its end in the parent's coordinates, inside a layer of size.
  place(ends: HandleEnds, color: string, size: { width: number; height: number }): void {
    // Hidden and left unsized while no handle shows, so it adds nothing to the scroller's overflow.
    const shown = ORDER.some((kind) => ends[kind]);
    this.write(this.layer, 'display', shown ? 'block' : 'none');
    if (shown) {
      this.write(this.layer, 'width', `${size.width}px`);
      this.write(this.layer, 'height', `${size.height}px`);
    }
    if (color !== this.fill) {
      this.fill = color;
      for (const { path } of this.els.values()) path.setAttribute('fill', color);
    }
    for (const [kind, { box }] of this.els) {
      const r = ends[kind];
      if (!r) {
        this.write(box, 'display', 'none');
        continue;
      }
      this.write(box, 'display', 'block');
      this.write(box, 'left', `${r.x - SIZE * TIP[kind] - (HIT - SIZE) / 2}px`);
      this.write(box, 'top', `${r.y + r.height}px`);
    }
  }

  // The handle under a page point, if one shows there.
  hit(clientX: number, clientY: number): HandleKind | null {
    for (const kind of ORDER) {
      const box = this.els.get(kind)?.box;
      if (!box || box.style.display === 'none') continue;
      const r = box.getBoundingClientRect();
      if (clientX >= r.left && clientX < r.right && clientY >= r.top && clientY < r.bottom)
        return kind;
    }
    return null;
  }

  // The page y of a handle's top, the bottom of the row it points at.
  top(kind: HandleKind): number {
    return this.els.get(kind)?.box.getBoundingClientRect().top ?? 0;
  }

  // While a handle drags, points under it read the text beneath.
  set dragging(on: boolean) {
    for (const { box } of this.els.values()) box.style.pointerEvents = on ? 'none' : 'auto';
  }

  // Writes a style only when it changed, so an unchanged draw keeps the layout valid.
  private write(el: HTMLElement, key: string, value: string): void {
    let last = this.written.get(el);
    if (!last) {
      last = {};
      this.written.set(el, last);
    }
    if (last[key] === value) return;
    last[key] = value;
    el.style.setProperty(key, value);
  }
}

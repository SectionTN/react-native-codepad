/// <reference lib="dom" />

// Fine enough to notice a move by a twentieth of what is watched.
const SHARES = Array.from({ length: 21 }, (_, i) => i / 20);

type Watched = { el: HTMLElement; box: DOMRect };

const same = (a: DOMRectReadOnly, b: DOMRectReadOnly) =>
  Math.abs(a.left - b.left) < 0.5 && Math.abs(a.top - b.top) < 0.5;

// Tells when an element moved on the screen, without work while it stays: the browser watches an area of its size.
export class PlaceWatch {
  private observers: IntersectionObserver[] = [];
  private watched: Watched[] = [];

  constructor(private readonly moved: () => void) {}

  // From where the elements are now on, once after each draw. Several, since one that something cuts away is not seen.
  look(els: HTMLElement[]): void {
    if (typeof IntersectionObserver === 'undefined') return;
    const now = els.map((el) => ({ el, box: el.getBoundingClientRect() }));
    const still = now.every(({ el, box }, i) => {
      const last = this.watched[i];
      return last?.el === el && same(last.box, box);
    });
    if (still) return;
    this.stop();
    this.watched = now;
    this.observers = now.map((one) => this.watch(one));
  }

  stop(): void {
    for (const observer of this.observers) observer.disconnect();
    this.observers = [];
    this.watched = [];
  }

  private watch({ el, box }: Watched): IntersectionObserver {
    const { clientWidth, clientHeight } = document.documentElement;
    const sides = [box.top, clientWidth - box.right, clientHeight - box.bottom, box.left];
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry || same(entry.boundingClientRect, box)) return;
        this.stop();
        this.moved();
      },
      {
        // A page inside a frame of another one would be measured by the outer window.
        root: window.parent === window ? null : document,
        rootMargin: sides.map((side) => `${-Math.floor(side)}px`).join(' '),
        threshold: SHARES,
      },
    );
    observer.observe(el);
    return observer;
  }
}

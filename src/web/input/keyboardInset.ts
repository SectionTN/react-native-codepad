/// <reference lib="dom" />
import { div } from '../dom';
import type { Box } from './PointerHost';

// The editor's overlap with what the visual viewport lost from the layout viewport, which a keyboard covers.
export function keyboardOverlap(
  editorBottom: number,
  viewportTop: number,
  viewportHeight: number,
  layoutHeight: number,
): number {
  return Math.max(0, Math.min(editorBottom, layoutHeight) - (viewportTop + viewportHeight));
}

// The keyboard's overlap with an element's box, with the keyboard's top raised by raise px. 0 where the page has no
// visual viewport or is pinch-zoomed.
export function overlapOf(el: HTMLElement, raise = 0): number {
  const vv = typeof window === 'undefined' ? undefined : window.visualViewport;
  if (!vv || Math.abs(vv.scale - 1) > 0.01) return 0;
  const bottom = el.getBoundingClientRect().bottom;
  const layout = document.documentElement.clientHeight;
  return Math.round(keyboardOverlap(bottom, vv.offsetTop, vv.height - raise, layout));
}

// The visual viewport's bottom in page coordinates, where a keyboard's top sits. MAX_SAFE_INTEGER where the page has
// no visual viewport or is pinch-zoomed.
export function keyboardTopIn(): number {
  const vv = typeof window === 'undefined' ? undefined : window.visualViewport;
  if (!vv || Math.abs(vv.scale - 1) > 0.01) return Number.MAX_SAFE_INTEGER;
  return vv.offsetTop + vv.height;
}

// The visual viewport's bottom in an element's own coordinates: the lowest point the keyboard leaves uncovered.
export function visibleBottomIn(el: HTMLElement): number {
  const vv = typeof window === 'undefined' ? undefined : window.visualViewport;
  const bottom = vv ? vv.offsetTop + vv.height : document.documentElement.clientHeight;
  return bottom - el.getBoundingClientRect().top;
}

// Less than any keyboard on a screen covers.
const LOWEST_KEYBOARD = 120;

// An iPhone or an iPad. Both call themselves a Mac for desktop pages, but no Mac takes several touches.
export function isAppleTouch(): boolean {
  if (typeof navigator === 'undefined') return false;
  const { platform, maxTouchPoints } = navigator;
  return /iPhone|iPad|iPod/.test(platform) || (/Mac/.test(platform) && maxTouchPoints > 1);
}

// An iPad, whose windows a person makes smaller by hand.
function isPad(): boolean {
  return isAppleTouch() && !/iPhone|iPod/.test(navigator.platform);
}

// Whether a keyboard on the screen is up, where its keys do not say so: always on those two, else when it covers the page.
export function screenKeyboardUp(): boolean {
  if (isAppleTouch()) return true;
  const vv = typeof window === 'undefined' ? undefined : window.visualViewport;
  if (!vv) return false;
  return document.documentElement.clientHeight - vv.height * vv.scale > LOWEST_KEYBOARD;
}

// The tallest the window was at its width, which says how much a page shrank it for the keyboard.
const tallest = { width: 0, height: 0 };

export function seeWindow(): void {
  const { clientHeight } = document.documentElement;
  if (window.innerWidth !== tallest.width) {
    tallest.width = window.innerWidth;
    tallest.height = 0;
  }
  tallest.height = Math.max(tallest.height, clientHeight);
}

// Whether a keyboard takes the bottom of the window. A floating one, a bar of shortcuts and a pinch zoom do not count.
export function keyboardDocked(typedOnScreen: boolean): boolean {
  const vv = typeof window === 'undefined' ? undefined : window.visualViewport;
  if (!vv || Math.abs(vv.scale - 1) > 0.01) return false;
  const { clientHeight } = document.documentElement;
  if (clientHeight - vv.height > LOWEST_KEYBOARD) return true;
  // The window itself got lower, which a person can do to it on a computer and on an iPad too.
  seeWindow();
  return typedOnScreen && !isPad() && tallest.height - clientHeight > LOWEST_KEYBOARD;
}

const safe = { left: 0, right: 0, bottom: 0 };
let safeFor = '';

// What a notch and the bar at the bottom take. Only CSS knows, asked once for each size and way the phone is held.
export function safeArea(): Readonly<typeof safe> {
  const angle = window.screen.orientation?.angle ?? window.orientation;
  const now = `${window.innerWidth} ${window.innerHeight} ${angle}`;
  if (now === safeFor) return safe;
  safeFor = now;
  const probe = div(
    'position:fixed;visibility:hidden;padding:0 env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);',
  );
  document.body.append(probe);
  const { paddingLeft, paddingRight, paddingBottom } = getComputedStyle(probe);
  safe.left = Number.parseFloat(paddingLeft) || 0;
  safe.right = Number.parseFloat(paddingRight) || 0;
  safe.bottom = Number.parseFloat(paddingBottom) || 0;
  probe.remove();
  return safe;
}

// What the window shows, in client coordinates.
export function freeArea(): Box {
  const vv = window.visualViewport;
  const { clientWidth, clientHeight } = document.documentElement;
  if (!vv) return { left: 0, top: 0, right: clientWidth, bottom: clientHeight };
  const { offsetLeft: left, offsetTop: top } = vv;
  return { left, top, right: left + vv.width, bottom: top + vv.height };
}

// Calls back when the visual viewport moves or resizes, as the keyboard opens, closes or animates. Returns the removal.
export function watchViewport(changed: () => void): () => void {
  const vv = typeof window === 'undefined' ? undefined : window.visualViewport;
  if (!vv) return () => {};
  vv.addEventListener('resize', changed);
  vv.addEventListener('scroll', changed);
  return () => {
    vv.removeEventListener('resize', changed);
    vv.removeEventListener('scroll', changed);
  };
}

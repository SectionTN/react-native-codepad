/// <reference lib="dom" />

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

// Taller than the bar of shortcuts an iPad shows with a hardware keyboard, lower than a phone's keyboard on its side.
const LOWEST_KEYBOARD = 120;
// Narrower than any iPad.
const PHONE_WIDTH = 600;

// An iPhone or an iPad. Both call themselves a Mac for desktop pages, but no Mac takes several touches.
export function isAppleTouch(): boolean {
  if (typeof navigator === 'undefined') return false;
  const { platform, maxTouchPoints } = navigator;
  return /iPhone|iPad|iPod/.test(platform) || (/Mac/.test(platform) && maxTouchPoints > 1);
}

// The size tells the phone from the iPad only where both call themselves a Mac.
function isPhone(): boolean {
  if (!isAppleTouch()) return false;
  if (/iPhone|iPod/.test(navigator.platform)) return true;
  return Math.min(screen.width, screen.height) < PHONE_WIDTH;
}

// Whether a keyboard on the screen is up, where its keys do not say so: always on an iPhone, else when it covers the page.
export function screenKeyboardUp(): boolean {
  if (isPhone()) return true;
  const vv = typeof window === 'undefined' ? undefined : window.visualViewport;
  if (!vv) return false;
  return document.documentElement.clientHeight - vv.height * vv.scale > LOWEST_KEYBOARD;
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

/// <reference lib="dom" />

export function div(css: string): HTMLDivElement {
  const el = document.createElement('div');
  el.style.cssText = css;
  return el;
}

const written = new WeakMap<HTMLElement, Record<string, string>>();

// Writes a style, or the text under key text, only when it changed, so an unchanged draw keeps the layout valid.
export function put(el: HTMLElement, key: string, value: string): void {
  let last = written.get(el);
  if (!last) {
    last = {};
    written.set(el, last);
  }
  if (last[key] === value) return;
  last[key] = value;
  if (key === 'text') el.textContent = value;
  else el.style.setProperty(key, value);
}

/// <reference lib="dom" />

// Takes back what a page says about each element and its backdrop. The ids nobody has make it stronger than those rules.
const RULES = `
[data-codepad-suggestions]:not(#_):not(#_):not(#_) { all: initial; direction: ltr; }
[data-codepad-suggestions] *:not(#_):not(#_):not(#_) { all: unset; display: block; box-sizing: border-box; direction: ltr; }
[data-codepad-suggestions] *::before, [data-codepad-suggestions] *::after { content: none !important; }
[data-codepad-suggestions]::backdrop { display: none !important; }`;
let sheet: CSSStyleSheet | null = null;

// A sheet made by a script holds on a page that allows no other styles. Asked at each list, since a page can drop it.
export function keepRules(): void {
  if (!('adoptedStyleSheets' in document)) {
    keepStyle();
    return;
  }
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(RULES);
  }
  if (!document.adoptedStyleSheets.includes(sheet))
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

// For a browser that takes no sheet from a script.
function keepStyle(): void {
  const id = 'codepad-suggestions';
  if (document.getElementById(id)) return;
  const style = document.createElement('style');
  style.id = id;
  style.textContent = RULES;
  document.head.append(style);
}

/// <reference lib="dom" />

// The list, and the chip that goes to the next placeholder.
const HOSTS = ':is([data-codepad-suggestions], [data-codepad-snippet])';
// Takes back what a page says about each element and its backdrop. The ids nobody has make it stronger than those rules.
const RULES = `
${HOSTS}:not(#_):not(#_):not(#_) { all: initial; direction: ltr; }
${HOSTS} *:not(#_):not(#_):not(#_) { all: unset; display: block; box-sizing: border-box; direction: ltr; }
${HOSTS} *::before, ${HOSTS} *::after { content: none !important; }
${HOSTS}::backdrop { display: none !important; }`;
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

import type { Rect } from '../types';

export type MenuActions = {
  canCut(): boolean;
  canCopy(): boolean;
  canPaste(): boolean;
  cut(): void;
  copy(): void;
  paste(): void;
  selectAll(): void;
  // Runs whenever the menu closes, whatever closed it: an item, the editor, or another editor's menu.
  hidden(): void;
};

export type MenuTheme = { background: string; foreground: string; border: string };

type Item = { label: string; enabled(): boolean; run(): void; keepsMenu: boolean };

// The space between the menu and what it points at.
const GAP = 8;

// One menu shows on the page at a time.
let active: EditMenu | null = null;

// The floating Cut, Copy, Paste and Select all bar, fixed on the page so it can leave the editor's box.
export class EditMenu {
  private readonly el = document.createElement('div');
  private readonly items: Item[];
  private isShown = false;
  private labels = '';
  private size = { width: 0, height: 0 };
  private themed = '';

  constructor(private readonly actions: MenuActions) {
    this.items = [
      { label: 'Cut', enabled: () => actions.canCut(), run: () => actions.cut(), keepsMenu: false },
      {
        label: 'Copy',
        enabled: () => actions.canCopy(),
        run: () => actions.copy(),
        keepsMenu: false,
      },
      {
        label: 'Paste',
        enabled: () => actions.canPaste(),
        run: () => actions.paste(),
        keepsMenu: false,
      },
      { label: 'Select all', enabled: () => true, run: () => actions.selectAll(), keepsMenu: true },
    ];
    this.el.dataset.codepadMenu = '';
    this.el.style.cssText =
      'position:fixed;left:0;top:0;display:none;z-index:2147483647;border-radius:8px;overflow:hidden;' +
      'box-shadow:0 2px 8px rgba(0,0,0,0.25);font:14px system-ui;user-select:none;-webkit-user-select:none;' +
      '-webkit-touch-callout:none;white-space:nowrap;';
    // The textarea keeps the focus, so Copy and Cut act on the editor's selection.
    for (const type of ['pointerdown', 'mousedown'])
      this.el.addEventListener(type, (e) => e.preventDefault());
    this.el.addEventListener('click', (e) => {
      const button = (e.target as Element).closest('button');
      const item = this.items.find((i) => i.label === button?.textContent);
      if (!item) return;
      if (!item.keepsMenu) this.hide();
      item.run();
    });
    document.body.append(this.el);
  }

  get shown(): boolean {
    return this.isShown;
  }

  show(): void {
    if (active && active !== this) active.hide();
    active = this;
    this.isShown = true;
  }

  hide(): void {
    const was = this.isShown;
    this.isShown = false;
    if (active === this) active = null;
    this.el.style.display = 'none';
    if (was) this.actions.hidden();
  }

  // Places the menu above the anchor, or below when the visible area has no room above. Both in page coordinates.
  place(anchor: Rect | null, visible: Rect, theme: MenuTheme): void {
    const out =
      !anchor ||
      anchor.y + anchor.height < visible.y ||
      anchor.y > visible.y + visible.height ||
      anchor.x + anchor.width < visible.x ||
      anchor.x > visible.x + visible.width;
    if (!this.isShown || out) {
      this.el.style.display = 'none';
      return;
    }
    this.theme(theme);
    this.build();
    const { width, height } = this.size;
    let top = anchor.y - GAP - height;
    if (top < visible.y) top = anchor.y + anchor.height + GAP;
    // With room neither above nor below, the menu sits as high as it can inside the visible area, as Android's toolbar.
    if (top + height > visible.y + visible.height) top = visible.y;
    const centre = anchor.x + anchor.width / 2;
    const left = Math.max(
      visible.x,
      Math.min(centre - width / 2, visible.x + visible.width - width),
    );
    this.el.style.left = `${Math.round(left)}px`;
    this.el.style.top = `${Math.round(top)}px`;
  }

  destroy(): void {
    this.hide();
    this.el.remove();
  }

  // The buttons of the actions that apply now, measured again only when that set changes.
  private build(): void {
    const items = this.items.filter((i) => i.enabled());
    const labels = items.map((i) => i.label).join('\n');
    this.el.style.display = 'flex';
    if (labels === this.labels) return;
    this.labels = labels;
    this.el.replaceChildren(
      ...items.map((item) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = item.label;
        button.style.cssText =
          'height:44px;padding:0 16px;border:0;margin:0;background:transparent;color:inherit;font:inherit;cursor:pointer;';
        return button;
      }),
    );
    this.size = { width: this.el.offsetWidth, height: this.el.offsetHeight };
  }

  private theme(t: MenuTheme): void {
    const key = `${t.background} ${t.foreground} ${t.border}`;
    if (key === this.themed) return;
    this.themed = key;
    this.el.style.background = t.background;
    this.el.style.color = t.foreground;
    this.el.style.border = `1px solid ${t.border}`;
    this.labels = '';
  }
}

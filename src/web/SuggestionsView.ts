/// <reference lib="dom" />
import type { CompletionController } from './CompletionController';
import type { CompletionState } from './core/Completions';
import type { CoreModule } from './core/module';
import type { SnippetState } from './core/Snippets';
import { div, put } from './dom';
import type { ViewOptions } from './EditorView';
import type { InputHost } from './input/InputHost';
import {
  freeArea,
  keyboardDocked,
  safeArea,
  seeWindow,
  watchViewport,
} from './input/keyboardInset';
import type { Box } from './input/PointerHost';
import type { Span } from './input/units';
import { SnippetBar } from './SnippetBar';
import { snippetChip } from './SnippetController';
import { STRIP_HEIGHT } from './StripFrame';
import { FINGER_REACH, SuggestionCover, TAP_MS } from './SuggestionCover';
import type { SuggestionFrame } from './SuggestionPanel';
import { SuggestionPopup, type WordBox } from './SuggestionPopup';
import type { SuggestionLook } from './SuggestionRow';
import { SuggestionStrip } from './SuggestionStrip';
import { hideLayer, makeLayer, placeOfLayers, raiseLayer } from './suggestionLayer';
import { countLabel, rowName, suggestionStyle } from './suggestionStyle';
import { PlaceWatch } from './watchPlace';

export type SuggestionsHooks = {
  options(): Pick<ViewOptions, 'completions' | 'popup' | 'fontSize' | 'keyboardOffset'>;
  // Where the word is on the screen, null while its line is not drawn.
  wordBox(start: number, end: number): WordBox | null;
  // Puts in the item with this id of the core, as a click on it does.
  accept(id: number): void;
  // A click at this point of the page took an item, or ended a snippet.
  tapTaken(x: number, y: number, time: number): void;
  // Whether a click is the second half of a double tap that began so.
  tapRepeats(x: number, y: number, time: number): boolean;
  snippet(): SnippetState;
  // Goes to the next placeholder. False when that ended the snippet.
  next(): boolean;
  // Asks for a frame, which calls draw.
  wake(): void;
};

// How long a list opened by hand waits for an answer before it says that it loads.
const LOADING_MS = 300;
// How long the strip stays after the last match, so that it does not blink between two words.
const STAY_MS = 600;
// A press that moves further than this is no click.
const CLICK_MOVES = 8;
// How long a finger rests before its row looks pressed, so that one that scrolls the list shows nothing.
const PRESS_SHOWS_MS = 60;
// Until it is gone the list takes every press, so that none reaches what is under it.
type Phase =
  // A person can take something from it.
  | 'open'
  // A strip between two words.
  | 'staying'
  // It moves out.
  | 'closing'
  // Only the place of a press that is still down is kept.
  | 'covered'
  | 'gone';
// id: the item under the pointer when it went down, -1 when a click would take nothing. still: a click can come of it.
// reach: how far from it the second half of a double click can land.
type Press = { id: number; pointer: number; x: number; y: number; reach: number; still: boolean };

let made = 0;
// One list shows on the page at a time.
let active: SuggestionsView | null = null;

// The suggestions the editor draws itself: which panel shows them and when, the pointer, and what a screen reader hears.
export class SuggestionsView {
  private readonly name = `codepad-suggestions-${++made}`;
  // In front of everything on the page, made when a list first opens.
  private host: HTMLDivElement | null = null;
  private popup: SuggestionPopup | null = null;
  private strip: SuggestionStrip | null = null;
  // The chip on the keyboard while a snippet goes on, under any list. Made when it first shows.
  private bar: SnippetBar | null = null;
  private phase: Phase = 'gone';
  // What is on the screen until the phase is gone.
  private panel: SuggestionPopup | SuggestionStrip | null = null;
  // Ends the phase it was started in.
  private ending: ReturnType<typeof setTimeout> | undefined;
  private readonly status = div(
    'position:absolute;left:0;top:0;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;',
  );
  // The list as last drawn.
  private version = -1;
  private start = 0;
  private count = 0;
  private selected = -1;
  private ids: number[] = [];
  // The editor's font that its sizes are for.
  private font = '';
  private counted = false;
  private look: SuggestionLook | null = null;
  // The last list that opened, and whether its answer takes long.
  private opening: Span | null = null;
  private slow = false;
  private loading: ReturnType<typeof setTimeout> | undefined;
  // What moved the highlight since the last frame.
  private movedBy: 'key' | 'mouse' | null = null;
  // Null once the pointer is up.
  private press: Press | null = null;
  private pressShows: ReturnType<typeof setTimeout> | undefined;
  private pressEnds: ReturnType<typeof setTimeout> | undefined;
  // Over the place of a press that is still down when the list is gone.
  private readonly held = div(
    `position:fixed;display:none;width:${CLICK_MOVES * 2}px;height:${CLICK_MOVES * 2}px;`,
  );
  private readonly cover = new SuggestionCover();
  private mouse: { x: number; y: number } | null = null;
  private readonly place: PlaceWatch;
  private readonly offViewport: () => void;
  private readonly onPointerDown = (e: Event) => {
    const { pointerType, pointerId, isPrimary } = e as PointerEvent;
    // The first finger of a new touch, so the last one is up, though nobody said so.
    if (isPrimary && this.press && this.press.pointer !== pointerId) this.release();
    this.list.pointerDown(pointerType);
  };
  // Wherever it lifts.
  private readonly onPointerUp = (e: Event) => {
    const { pointerType, pointerId } = e as PointerEvent;
    if (this.press?.pointer !== pointerId) return;
    if (e.type === 'pointercancel') this.noClick();
    // The click of a mouse comes in the same task, that of a finger can come later.
    const later = pointerType !== 'mouse' && this.press.still;
    this.panel?.showPress(-1);
    clearTimeout(this.pressShows);
    clearTimeout(this.pressEnds);
    this.pressEnds = setTimeout(() => this.release(), later ? TAP_MS : 0);
  };
  // Heard on the whole page while a press lasts, since the list can get smaller under it.
  private readonly onPressMove = (e: PointerEvent) => {
    const { press } = this;
    if (press?.pointer !== e.pointerId) return;
    // A move with no button: it came up where the page heard nothing of it.
    if (e.pointerType !== 'touch' && e.buttons === 0) this.release();
    else if (this.far(e)) this.noClick();
  };
  private readonly onPrint = () => this.dismiss();

  constructor(
    private readonly m: CoreModule,
    private readonly root: HTMLElement,
    private readonly input: InputHost,
    private readonly list: CompletionController,
    private readonly hooks: SuggestionsHooks,
  ) {
    // There before a list opens, since a screen reader says only what changes in it.
    this.status.setAttribute('role', 'status');
    this.status.setAttribute('aria-live', 'polite');
    root.append(this.status);
    input.offerList(true);
    this.place = new PlaceWatch(hooks.wake);
    this.listen('addEventListener');
    seeWindow();
    this.offViewport = watchViewport(() => {
      seeWindow();
      hooks.wake();
    });
  }

  // The rows Page Up and Page Down move by, 0 for a strip, which has no highlight.
  get pageRows(): number {
    return this.phase === 'open' && this.panel === this.popup ? (this.popup?.rows ?? 0) : 0;
  }

  // Whether a list that opens now is a strip.
  opensStrip(): boolean {
    const { display } = this.hooks.options().completions;
    return display === 'strip' || (display === 'auto' && this.docked());
  }

  // What a strip takes at the bottom, kept free all the time so that a word never scrolls the text. Beside a popup only a snippet needs it.
  stripRoom(): number {
    if (!this.opensStrip() && !this.chip()) return 0;
    return STRIP_HEIGHT + (this.docked() ? 0 : safeArea().bottom);
  }

  // The highlight moves by a key, so its row is said.
  movedByKey(): void {
    this.movedBy = 'key';
  }

  // Once per frame after the text, so the list is where its word is. seen: the word was in view since the list opened.
  draw(seen: boolean): void {
    const wasStrip = this.panel !== null && this.panel === this.strip;
    this.drawList(seen);
    if (this.bar?.onScreen || this.hooks.snippet().active) this.drawBar(wasStrip);
  }

  private drawList(seen: boolean): void {
    const state = this.list.current;
    // A strip belongs to the keyboard it stands on.
    if (state?.open && state.strip && !this.opensStrip()) this.list.hide();
    if (this.phase === 'staying') {
      if (!this.opensStrip()) this.vanish();
      else if (this.list.dismissed) this.close();
    }
    const now = this.list.current;
    if (now?.open && this.update(now, seen)) return;
    if (this.phase === 'open') this.leave();
    else if (this.phase === 'staying') this.strip?.place(this.area());
  }

  destroy(): void {
    this.vanish();
    this.bar?.destroy();
    this.host?.remove();
    this.status.remove();
    this.input.offerList(false);
    this.listen('removeEventListener');
    clearTimeout(this.loading);
    this.offViewport();
  }

  private listen(change: 'addEventListener' | 'removeEventListener'): void {
    document[change]('pointerdown', this.onPointerDown, true);
    for (const type of ['pointerup', 'pointercancel'])
      document[change](type, this.onPointerUp, true);
    window[change]('beforeprint', this.onPrint);
    window[change]('orientationchange', this.hooks.wake);
  }

  private docked(): boolean {
    return keyboardDocked(this.list.typedOnScreen);
  }

  // Where a list can be: above the keyboard and the app's bar on it, and inside the safe area.
  private area(): Box {
    const { left, top, right, bottom } = freeArea();
    const offset = Math.max(0, this.hooks.options().keyboardOffset);
    if (this.docked()) return { left, top, right, bottom: bottom - offset };
    return {
      left,
      top,
      right,
      bottom: bottom - (this.panel === this.strip ? offset : 0) - safeArea().bottom,
    };
  }

  // What the chip of a snippet says, whatever list is open over it. Null without one.
  private chip(list: 'popup' | 'strip' | null = null): 'next' | 'done' | null {
    const snippet = this.hooks.snippet();
    const { display } = this.hooks.options().completions;
    return snippet.active ? snippetChip(snippet, display, this.docked(), list) : null;
  }

  // stood: a strip with a list was on the screen until now, so its place was taken already.
  private drawBar(stood: boolean): void {
    const open = this.phase === 'open' ? this.panel : null;
    const chip = this.chip(open && (open === this.strip ? 'strip' : 'popup'));
    const { completions, popup: colors, fontSize } = this.hooks.options();
    if (chip && colors) {
      this.bar ??= new SnippetBar(this.root, (e) => this.nextStop(e));
      const { labelSize: size } = suggestionStyle('', fontSize, true);
      const look = { text: completions.labels[chip], colors, size };
      const comes = !this.bar.onScreen;
      this.bar.show(look, this.area(), safeArea(), !stood);
      if (comes) this.cover.stayInFront();
    }
    // The chips of a list stand there, or the keyboard is gone.
    else if (this.chip() || !this.docked()) this.bar?.vanish();
    else this.bar?.leave();
  }

  // A click on the chip. The second tap of a fast double tap goes on too, but not one that began on an item of the list.
  private nextStop(e: MouseEvent): void {
    const { clientX: x, clientY: y, timeStamp, detail } = e;
    // A screen reader clicks with no pointer.
    const byPointer = detail > 0;
    if (byPointer && this.hooks.tapRepeats(x, y, timeStamp)) return;
    if (!this.hooks.next() && byPointer) this.endTaken(x, y, timeStamp);
  }

  // A tap on Done. The bar slides out from under the finger, and a second tap there is meant for nothing behind it.
  private endTaken(x: number, y: number, time: number): void {
    this.cover.show(placeOfLayers(this.root), x, y, FINGER_REACH);
    this.hooks.tapTaken(x, y, time);
  }

  // Draws the open list. False when it has nothing to show.
  private update(state: CompletionState, seen: boolean): boolean {
    const { completions, popup: colors, fontSize } = this.hooks.options();
    const { labels } = completions;
    if (this.opening !== this.list.opening) this.opened(state);
    const message = this.messageOf(state);
    if (!colors || (state.count === 0 && !message)) return false;
    const word = seen ? this.hooks.wordBox(state.start, state.end) : null;
    // The textarea is small and stands at the caret, the line still shows where something cuts the top of it.
    if (word && !state.strip) this.place.look([this.input.textarea, word.line]);
    if (!word) {
      // The editor went away under an open list.
      if (this.phase === 'open') this.list.hide();
      return false;
    }
    const looks = colors !== this.look?.colors || labels !== this.look?.labels;
    const changed = state.version !== this.version || looks;
    const head = this.list.head();
    const ids = changed ? head.map((row) => row.id) : this.ids;
    // An edit in front of the word moves it, another word brings other items.
    const other = state.start !== this.start && !ids.some((id) => this.ids.includes(id));
    const shown = this.phase === 'open';
    const font = `${fontSize} ${this.root.style.fontFamily}`;
    const opens = !shown || other || font !== this.font;
    this.font = font;
    const longer = state.count >= this.count && this.ids.every((id, i) => id === ids[i]);
    if (opens) this.begin(state.strip, fontSize);
    if (looks || !this.look) {
      const forced = matchMedia('(forced-colors: active)').matches;
      this.look = { colors, labels, forced };
    }
    const frame: SuggestionFrame = {
      count: state.count,
      selected: state.selected,
      message,
      head,
      rows: (first, count) => this.list.rows(first, count),
      look: this.look,
      changed: changed || opens,
      fresh: opens || !longer,
      follow: opens || (state.selected !== this.selected && this.movedBy !== 'mouse') || !longer,
    };
    const name = message === null ? countLabel(labels, state.count) : '';
    if (!this.show(frame, word, name)) {
      this.list.hide();
      if (!shown) this.vanish();
      return false;
    }
    this.describe(frame, name);
    this.version = state.version;
    this.start = state.start;
    this.count = state.count;
    this.selected = state.selected;
    this.ids = ids;
    this.movedBy = null;
    return true;
  }

  // False when there is no room for a row.
  private show(frame: SuggestionFrame, word: WordBox, name: string): boolean {
    const area = this.area();
    const safe = safeArea();
    if (this.panel === this.strip) {
      this.strip?.show(frame, area, safe, name);
      return true;
    }
    const left = Math.max(area.left, safe.left);
    const right = Math.min(area.right, document.documentElement.clientWidth - safe.right);
    // The chip of a snippet stays free.
    const bottom = area.bottom - (this.chip('popup') ? STRIP_HEIGHT : 0);
    return this.popup?.show(frame, word, { ...area, left, right, bottom }, name) ?? false;
  }

  // Another list opened in the core.
  private opened(state: CompletionState): void {
    this.opening = this.list.opening;
    this.slow = false;
    clearTimeout(this.loading);
    if (!state.byHand || state.count > 0) return;
    this.loading = setTimeout(() => {
      this.slow = true;
      this.hooks.wake();
    }, LOADING_MS);
  }

  // What a list opened by hand says while it has no items. A letter typed since asked for nothing.
  private messageOf(state: CompletionState): string | null {
    const { start, end } = this.list.opening;
    if (state.count > 0 || !state.byHand || state.start !== start || state.end !== end) return null;
    const { labels } = this.hooks.options().completions;
    if (!state.loading) return labels.empty || null;
    return (this.slow && labels.loading) || null;
  }

  private begin(asStrip: boolean, fontSize: number): void {
    if (active && active !== this) active.dismiss();
    active = this;
    const { phase } = this;
    this.phase = 'open';
    clearTimeout(this.ending);
    const host = this.host ?? this.makeHost();
    const style = suggestionStyle(this.root.style.fontFamily, fontSize, this.list.byTouch);
    if (asStrip) this.strip ??= new SuggestionStrip(this.name);
    else this.popup ??= new SuggestionPopup(this.m, this.name);
    const panel = (asStrip ? this.strip : this.popup) as SuggestionPopup | SuggestionStrip;
    if (this.panel !== panel) {
      this.panel?.stop();
      host.replaceChildren(panel.el, this.held);
      host.dataset.codepadSuggestions = asStrip ? 'strip' : 'popup';
    }
    this.panel = panel;
    put(panel.el, 'display', 'block');
    put(this.held, 'display', 'none');
    raiseLayer(host, placeOfLayers(this.root));
    this.cover.stayInFront();
    this.counted = false;
    this.look = null;
    this.mouse = null;
    this.release();
    // Another word's list takes the place of one that is on the screen still, and a strip that of the chip.
    const stands = phase === 'open' || phase === 'staying' || (asStrip && this.bar?.onScreen);
    panel.open(style, !stands);
  }

  // The list closed in the core. A strip stays a moment, unless the person sent it away.
  private leave(): void {
    this.quiet();
    const strip = this.panel === this.strip;
    // The chip of a snippet takes its place at once.
    if (strip && (!this.opensStrip() || this.chip())) this.vanish();
    else if (strip && !this.list.dismissed) {
      this.phase = 'staying';
      this.strip?.keepStill(true);
      this.ending = setTimeout(() => this.close(), STAY_MS);
    } else this.close();
  }

  // Nothing can be taken any more, and a screen reader hears of no list.
  private quiet(): void {
    this.version = -1;
    this.selected = -1;
    this.ids = [];
    this.movedBy = null;
    this.place.stop();
    this.noClick(false);
    this.input.describeList(null, null);
    put(this.status, 'text', '');
  }

  private close(): void {
    clearTimeout(this.ending);
    this.phase = 'closing';
    this.panel?.close(() => this.coverPress());
  }

  // A finger that is still down would go to what was under the list.
  private coverPress(): void {
    const { press, panel, held } = this;
    if (!press || !panel) {
      this.vanish();
      return;
    }
    this.phase = 'covered';
    put(panel.el, 'display', 'none');
    put(held, 'left', `${press.x - CLICK_MOVES}px`);
    put(held, 'top', `${press.y - CLICK_MOVES}px`);
    put(held, 'display', 'block');
  }

  // Off the screen at once.
  private vanish(): void {
    clearTimeout(this.ending);
    const { host, panel } = this;
    this.phase = 'gone';
    this.place.stop();
    this.release();
    this.panel = null;
    if (!panel || !host) return;
    panel.stop();
    hideLayer(host);
    if (active === this) active = null;
  }

  // For the list of another editor, and before the page is printed.
  private dismiss(): void {
    this.list.hide();
    this.quiet();
    this.vanish();
    this.bar?.vanish();
  }

  private describe(frame: SuggestionFrame, name: string): void {
    const row = this.panel?.nameOf(frame.selected) ?? null;
    this.input.describeList(frame.message === null ? this.name : null, row);
    if (frame.message !== null) put(this.status, 'text', frame.message);
    else if (!this.counted) {
      this.counted = true;
      put(this.status, 'text', name);
    } else if (this.movedBy === 'key' && frame.selected >= 0) {
      const [selected] = frame.rows(frame.selected, 1);
      if (selected) put(this.status, 'text', rowName(selected, frame.look.labels));
    }
  }

  private makeHost(): HTMLDivElement {
    const host = makeLayer();
    host.addEventListener('pointerdown', (e) => this.pressed(e));
    host.addEventListener('pointermove', (e) => this.pointerMoved(e));
    host.addEventListener('click', (e) => this.clicked(e));
    host.addEventListener('wheel', (e) => this.panel?.wheel(e), { passive: false });
    // A scroll does not bubble.
    host.addEventListener(
      'scroll',
      () => {
        if (this.panel?.scrolled()) this.noClick();
        this.hooks.wake();
      },
      { capture: true, passive: true },
    );
    this.host = host;
    return host;
  }

  private pressed(e: PointerEvent): void {
    this.release();
    const { panel } = this;
    const takes = this.phase === 'open' && e.button === 0 && panel !== null;
    const id = takes ? panel.hold(e.target) : -1;
    const reach = e.pointerType === 'mouse' ? CLICK_MOVES : FINGER_REACH;
    this.press = { id, pointer: e.pointerId, x: e.clientX, y: e.clientY, reach, still: true };
    document.addEventListener('pointermove', this.onPressMove, true);
    if (id < 0) return;
    if (e.pointerType === 'mouse') panel?.showPress(id);
    else this.pressShows = setTimeout(() => panel?.showPress(id), PRESS_SHOWS_MS);
  }

  // Whether an event is too far from the press to belong to its click.
  private far({ clientX, clientY }: MouseEvent): boolean {
    const { press } = this;
    return !press || Math.hypot(clientX - press.x, clientY - press.y) > CLICK_MOVES;
  }

  // The press goes on and takes nothing any more. moved: it became a scroll or a drag, of which no click comes.
  private noClick(moved = true): void {
    clearTimeout(this.pressShows);
    this.panel?.showPress(-1);
    if (!this.press) return;
    this.press.id = -1;
    if (moved) this.press.still = false;
  }

  // The press is over.
  private release(): void {
    clearTimeout(this.pressShows);
    clearTimeout(this.pressEnds);
    if (!this.press) return;
    this.press = null;
    document.removeEventListener('pointermove', this.onPressMove, true);
    this.panel?.release();
    if (this.phase === 'covered') this.coverPress();
  }

  private pointerMoved(e: PointerEvent): void {
    const { panel } = this;
    const before = this.mouse;
    if (e.pointerType !== 'mouse') return;
    this.mouse = { x: e.clientX, y: e.clientY };
    // Browsers send a move too when something moves under a mouse that rests.
    const moved = before
      ? e.clientX !== before.x || e.clientY !== before.y
      : e.movementX !== 0 || e.movementY !== 0;
    const index = moved && panel === this.popup ? (panel?.indexOf(e.target) ?? -1) : -1;
    if (index < 0 || index === this.selected) return;
    this.movedBy = 'mouse';
    this.list.highlight(index);
  }

  private clicked(e: MouseEvent): void {
    const { press, phase } = this;
    // The click of a finger that went down before the one that is down now.
    if (press && e.detail > 0 && this.far(e)) return;
    this.release();
    if (phase !== 'open') return;
    if (e.detail === 0) {
      // A screen reader clicks with no pointer.
      const id = this.panel?.idOf(e.target) ?? -1;
      if (id >= 0) this.hooks.accept(id);
    } else if (press && press.id >= 0) {
      this.cover.show(placeOfLayers(this.root), e.clientX, e.clientY, press.reach);
      this.hooks.tapTaken(e.clientX, e.clientY, e.timeStamp);
      this.hooks.accept(press.id);
    }
  }
}

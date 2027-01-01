import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { builtCore, loadCore } from '../../../tests/web/core';
import type { StyledCompletionOptions } from '../../completionStyle';
import { completionOptions, packAnswer } from '../../completions';
import type { NativeCompletionRequest, NativeCompletions } from '../../specs/CodeEditorView.nitro';
import type { CompletionAnswer } from '../../types';
import { CompletionController } from '../CompletionController';
import { EditorCore } from '../core/EditorCore';
import type { CoreModule } from '../core/module';

const dir = builtCore('build/web-test', 'cpp/web/build.sh --test');
const suite = dir ? describe : describe.skip;
let m: CoreModule;

beforeEach(async () => {
  if (dir) m ??= await loadCore(dir);
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

// An editor with its controller, typing through the core as the view does.
function open(options: StyledCompletionOptions | false, text = '', asStrip = false) {
  const core = new EditorCore(m, text);
  const requests: NativeCompletionRequest[] = [];
  const events: NativeCompletions[] = [];
  const keyboard = { composing: null as string | null };
  const wake = jest.fn();
  // Where the view draws offset 0, null for a line it does not draw.
  const view = { origin: { x: 40, y: 10 } as { x: number; y: number } | null, listens: true };
  const rectAt = jest.fn((offset: number) =>
    view.origin ? { x: view.origin.x + offset * 8, y: view.origin.y, width: 1, height: 20 } : null,
  );
  const list = new CompletionController(core, {
    composing: () => keyboard.composing,
    request: (r) => requests.push(r),
    changed: () => (view.listens ? (e) => events.push(e) : undefined),
    rectAt,
    strip: () => asStrip,
    wake,
  });
  list.configure(completionOptions(options, true));
  core.setSelection(text.length, text.length);
  const press = (key: string, code = `Key${key.toUpperCase()}`) => list.keyDown({ code });
  return {
    core,
    list,
    requests,
    events,
    keyboard,
    view,
    rectAt,
    wake,
    press,
    // One hardware key per letter.
    type(letters: string, code?: string) {
      for (const letter of letters) {
        press(letter, code);
        core.typeText(letter);
        list.afterInput(true);
        list.keyUp();
      }
    },
    answer: (id: number, answer: CompletionAnswer) => list.answer(id, packAnswer(answer)),
    // What the frame after it sends.
    event() {
      events.length = 0;
      list.report();
      return events[0];
    },
  };
}

const labels = (e: NativeCompletions | undefined) => e?.rows.map((row) => row.label);
const words = (count: number) => Array.from({ length: count }, (_, i) => ({ label: `co${i}` }));
const never = { provider: () => null, builtIn: false };

suite('CompletionController', () => {
  it('asks once, 100 ms after the second letter, with the text of that moment', () => {
    const { type, requests } = open(never, 'let ');
    type('c');
    jest.advanceTimersByTime(500);
    expect(requests).toEqual([]);
    type('o');
    jest.advanceTimersByTime(99);
    expect(requests).toEqual([]);
    type('n');
    jest.advanceTimersByTime(1);
    expect(requests).toEqual([
      {
        id: expect.any(Number),
        word: 'con',
        start: 4,
        end: 7,
        line: 0,
        column: 7,
        textBefore: 'let con',
        language: '',
        inside: 'code',
        reason: 'typing',
        revision: 3,
      },
    ]);
    jest.advanceTimersByTime(1000);
    expect(requests).toHaveLength(1);
  });

  it('never asks for a word that ended within the 100 ms', () => {
    const { type, requests } = open(never);
    type('co ');
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(1000);
    expect(requests).toEqual([]);
  });

  it('has one timer for the newest request, and none once it is asked', () => {
    const { type, requests } = open(never);
    type('co');
    type(' co');
    expect(jest.getTimerCount()).toBe(1);
    jest.advanceTimersByTime(100);
    expect(requests).toMatchObject([{ start: 3 }]);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('gives the letters in front of the caret as the word, and the whole word as the range', () => {
    const t = open(never, 'let Orders');
    t.core.setSelection(4, 4);
    t.type('fe');
    jest.advanceTimersByTime(100);
    expect(t.requests).toMatchObject([
      { word: 'fe', start: 4, end: 12, column: 6, textBefore: 'let fe' },
    ]);
    t.answer(t.requests[0]?.id ?? 0, [{ label: 'fetchOrders' }]);
    t.event();
    expect(t.list.accept(0)).toBe(true);
    expect(t.core.text()).toBe('let fetchOrders');
  });

  it('asks in a task of its own after a trigger character, so the key does not wait for the app', () => {
    const { type, requests } = open({ ...never, triggerCharacters: ['.'] }, 'app');
    type('.', 'Period');
    expect(requests).toEqual([]);
    jest.advanceTimersByTime(0);
    expect(requests).toMatchObject([{ word: '', textBefore: 'app.', reason: 'character' }]);
  });

  it('sends id 0 once when nobody waits for the request any more, and none after an answer', () => {
    const { type, requests, answer } = open(never);
    type('co');
    jest.advanceTimersByTime(100);
    type(' ');
    type(' ');
    expect(requests.map((r) => r.id)).toEqual([expect.any(Number), 0]);
    type('co');
    jest.advanceTimersByTime(100);
    answer(requests[2]?.id ?? 0, [{ label: 'count' }]);
    type(' ');
    expect(requests).toHaveLength(3);
  });

  it('sends an event only when the list changed, and one null for a list that closed', () => {
    const t = open({}, 'console ');
    t.type('c');
    expect(t.event()).toBeUndefined();
    t.type('o');
    expect(t.wake).toHaveBeenCalled();
    expect(t.event()).toMatchObject({ open: true, total: 1, selected: 0, start: 8, end: 10 });
    expect(t.event()).toBeUndefined();
    t.type(' ');
    expect(t.event()).toMatchObject({ open: false, rows: [] });
    t.type('x y');
    expect(t.event()).toBeUndefined();
  });

  it('says nothing about a list that never opened, though its provider worked', () => {
    const t = open(never);
    t.type('co');
    expect(t.event()).toBeUndefined();
    jest.advanceTimersByTime(100);
    t.answer(t.requests[0]?.id ?? 0, null);
    expect(t.event()).toBeUndefined();
  });

  it('gives the place of the start of the word, which stays while the word grows', () => {
    const t = open({}, 'console ');
    t.type('co');
    expect(t.event()?.rect).toEqual({ x: 40 + 8 * 8, y: 10, width: 1, height: 20 });
    t.type('n');
    expect(t.event()).toMatchObject({ end: 11, rect: { x: 104, y: 10 } });
  });

  it('sends the same rows again when only the place moved, and nothing when it did not', () => {
    const t = open({}, 'console ');
    t.type('co');
    const before = t.event();
    t.view.origin = { x: 40, y: -6 };
    const after = t.event();
    expect(after).toEqual({ ...before, rect: { x: 104, y: -6, width: 1, height: 20 } });
    expect(after?.rows).toBe(before?.rows);
    expect(t.event()).toBeUndefined();
    // What is left of a sum of fractions is no move.
    t.view.origin = { x: 40.004, y: -6.004 };
    expect(t.event()).toBeUndefined();
  });

  it('keeps the word in place when a letter comes with a fraction of a pixel', () => {
    const t = open({}, 'console ');
    t.type('co');
    const place = t.event()?.rect;
    t.view.origin = { x: 40 + 1 / 64, y: 10 - 1 / 64 };
    t.type('n');
    expect(t.event()?.rect).toEqual(place);
    t.view.origin = { x: 41, y: 10 };
    t.type('s');
    expect(t.event()?.rect).toMatchObject({ x: 105, y: 10 });
  });

  it('keeps the last place while the line is not drawn', () => {
    const t = open({}, 'console ');
    t.type('co');
    const place = t.event()?.rect;
    t.view.origin = null;
    expect(t.event()).toBeUndefined();
    t.type('n');
    expect(t.event()?.rect).toEqual(place);
  });

  it('looks for no place without an open list, nor without a listener', () => {
    const t = open({}, 'console ');
    t.type('c');
    t.event();
    t.view.listens = false;
    t.type('o');
    expect(t.event()).toBeUndefined();
    expect(t.rectAt).not.toHaveBeenCalled();
    // One that comes later hears of the open list.
    t.view.listens = true;
    expect(t.event()?.open).toBe(true);
    t.type(' ');
    t.event();
    t.rectAt.mockClear();
    t.view.origin = { x: 0, y: 0 };
    expect(t.event()).toBeUndefined();
    expect(t.rectAt).not.toHaveBeenCalled();
  });

  it('opened by hand it says at once that the provider works, then that nothing was found, until the next key', () => {
    const t = open(never);
    t.list.show();
    expect(t.event()).toMatchObject({ open: true, rows: [], total: 0, loading: true });
    jest.advanceTimersByTime(0);
    t.answer(t.requests[0]?.id ?? 0, null);
    expect(t.event()).toMatchObject({ open: true, rows: [], total: 0, loading: false });
    expect(t.list.key('enter')).toBe('pass');
    expect(t.event()?.open).toBe(false);
  });

  it('packs an answer the core reads, with its range and extra edits', () => {
    const t = open(never, 'a\napp.');
    t.list.show();
    jest.advanceTimersByTime(0);
    t.answer(t.requests[0]?.id ?? 0, [
      { label: 'skip', filterText: 'zz', insertText: 'no' },
      {
        label: 'map',
        insertText: 'map()',
        detail: 'Array',
        kind: 'method',
        range: { start: 2, end: 6 },
        extraEdits: [{ range: { start: 0, end: 0 }, text: 'use x\n' }],
      },
    ]);
    expect(t.event()?.rows).toEqual([
      { index: 1, label: 'map', kind: 'method' },
      { index: 0, label: 'skip', kind: 'text' },
    ]);
    expect(t.list.accept(0)).toBe(true);
    expect(t.core.text()).toBe('use x\na\nmap()');
  });

  it('accepts the row of the last event, though the list changed since', () => {
    const t = open(never);
    t.type('co');
    jest.advanceTimersByTime(100);
    t.answer(t.requests[0]?.id ?? 0, [{ label: 'cod' }, { label: 'config' }, { label: 'count' }]);
    expect(labels(t.event())).toEqual(['cod', 'config', 'count']);
    t.type('u');
    expect(t.list.accept(1)).toBe(true);
    expect(t.core.text()).toBe('config');
  });

  it('highlights the row of the last event by its item, and nothing outside it', () => {
    const t = open(never);
    t.type('co');
    jest.advanceTimersByTime(100);
    t.answer(t.requests[0]?.id ?? 0, [{ label: 'cod' }, { label: 'config' }, { label: 'conn' }]);
    t.event();
    t.type('n');
    t.list.select(2);
    expect(t.event()).toMatchObject({ selected: 1, total: 2 });
    t.list.select(40);
    expect(t.event()).toBeUndefined();
    t.list.select(-1);
    expect(t.event()).toMatchObject({ selected: -1 });
  });

  it('keeps the highlight inside the 100 items an app gets', () => {
    const t = open(never);
    t.type('co');
    jest.advanceTimersByTime(100);
    t.answer(t.requests[0]?.id ?? 0, words(250));
    expect(t.event()).toMatchObject({ total: 250, selected: 0 });
    expect(t.list.key('up')).toBe('handled');
    const last = t.event();
    expect(last?.rows).toHaveLength(100);
    expect(last?.selected).toBe(99);
    t.list.key('down');
    expect(t.event()?.selected).toBe(0);
    for (let i = 0; i < 13; i++) t.list.key('pageDown');
    expect(t.event()?.selected).toBe(99);
  });

  describe('the keyboard', () => {
    it('highlights a row for a key, and none for a keyboard on the screen', () => {
      const key = open({}, 'console ');
      key.type('co');
      expect(key.event()?.selected).toBe(0);
      // Android names no physical key.
      const screen = open({}, 'console ');
      screen.type('co', '');
      expect(screen.event()?.selected).toBe(-1);
      expect(screen.list.key('enter')).toBe('pass');
    });

    it('takes text without any key as typed on the screen', () => {
      const t = open({}, 'console ');
      t.type('c');
      t.core.typeText('o');
      t.list.afterInput(true);
      expect(t.event()?.selected).toBe(-1);
    });

    it('keeps the highlight for a letter from the keys of the app', () => {
      const t = open({}, 'console ');
      t.type('co');
      t.core.typeText('n');
      t.list.afterInput(true, true);
      expect(t.event()).toMatchObject({ selected: 0, end: 11 });
    });

    it('reads a keyboard that covers the page as one on the screen, whatever its keys say', () => {
      const t = open({}, 'console ');
      const covered = { scale: 1, height: 400 };
      Object.assign(globalThis, {
        window: { visualViewport: covered },
        document: { documentElement: { clientHeight: 700 } },
      });
      try {
        t.type('co');
        expect(t.event()?.selected).toBe(-1);
      } finally {
        Reflect.deleteProperty(globalThis, 'window');
        Reflect.deleteProperty(globalThis, 'document');
      }
    });

    // Runs use as if the page were on a device that calls itself platform.
    const on = <T>(platform: string, maxTouchPoints: number, use: () => T): T => {
      const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
      Object.defineProperty(globalThis, 'navigator', {
        value: { platform, maxTouchPoints },
        configurable: true,
      });
      try {
        return use();
      } finally {
        if (before) Object.defineProperty(globalThis, 'navigator', before);
        else Reflect.deleteProperty(globalThis, 'navigator');
      }
    };

    const APPLE: [string, number][] = [
      ['iPhone', 5],
      ['iPad', 5],
      // What both call themselves for desktop pages.
      ['MacIntel', 5],
    ];

    it('takes an iPhone and an iPad as a keyboard on the screen, though nothing covers the page and their keys look physical', () => {
      const typed = (platform: string, touches: number) =>
        on(platform, touches, () => {
          const t = open({}, 'console ');
          t.type('co');
          return [t.event()?.selected, t.list.key('enter')];
        });
      for (const [platform, touches] of APPLE)
        expect(typed(platform, touches)).toEqual([-1, 'pass']);
      expect(typed('MacIntel', 0)[0]).toBe(0);
    });

    it('takes the row the arrows went to with Enter there too, since only a keyboard with keys has arrows', () => {
      for (const [platform, touches] of APPLE)
        on(platform, touches, () => {
          const t = open({}, 'console content ');
          t.core.setClock(1000);
          t.type('co');
          // Past the moment in which the core lets no key accept.
          t.core.setClock(2000);
          // A row the app highlights, as under a finger, says nothing about the keyboard.
          t.event();
          t.list.select(1);
          expect(t.list.key('enter')).toBe('pass');
          t.press('ArrowDown', 'ArrowDown');
          expect(t.list.key('down')).toBe('handled');
          t.press('Enter', 'Enter');
          expect(t.list.key('enter')).toBe('accept');
          t.list.select(0);
          expect(t.list.key('enter')).toBe('pass');
          t.press('ArrowDown', 'ArrowDown');
          t.list.key('down');
          t.type('n');
          expect(t.event()?.selected).toBe(-1);
          t.core.setClock(3000);
          t.event();
          t.list.select(0);
          expect(t.list.key('enter')).toBe('pass');
        });
      // Elsewhere a browser tells the keyboards apart: an arrow of keys, then Enter on the screen.
      const both = open({}, 'console content ');
      both.core.setClock(1000);
      both.type('co');
      both.core.setClock(2000);
      both.press('ArrowDown', 'ArrowDown');
      expect(both.list.key('down')).toBe('handled');
      both.press('Enter', '');
      expect(both.list.key('enter')).toBe('pass');
      // A touch keyboard that covers the page, whose arrows and Enter look physical.
      Object.assign(globalThis, {
        window: { visualViewport: { scale: 1, height: 400 } },
        document: { documentElement: { clientHeight: 700 } },
      });
      try {
        const covered = open({}, 'console content ');
        covered.core.setClock(1000);
        covered.type('co');
        covered.core.setClock(2000);
        covered.press('ArrowDown', 'ArrowDown');
        expect(covered.list.key('down')).toBe('handled');
        covered.press('Enter', 'Enter');
        expect(covered.list.key('enter')).toBe('pass');
      } finally {
        Reflect.deleteProperty(globalThis, 'window');
        Reflect.deleteProperty(globalThis, 'document');
      }
      // Keys on a screen name no physical key, the arrows of such a keyboard neither.
      const android = open({}, 'console content ');
      android.core.setClock(1000);
      android.type('co', '');
      android.core.setClock(2000);
      android.press('ArrowDown', '');
      expect(android.list.key('down')).toBe('handled');
      expect(android.list.key('enter')).toBe('pass');
    });

    it('opens for a word a screen keyboard composes, and for no other composed text', () => {
      const compose = (text: string, code: string) => {
        const t = open({}, `${text}sole `);
        t.press(text, code);
        t.keyboard.composing = text;
        t.core.inputReplace(t.core.length, t.core.length, text);
        t.list.afterInput(true);
        return t.event()?.open ?? false;
      };
      expect(compose('con', '')).toBe(true);
      // A dead key or an input method on a hardware keyboard.
      expect(compose('con', 'KeyN')).toBe(false);
      expect(compose("co'n", '')).toBe(false);
      // An iPhone and an iPad mark only text that is not finished, such as pinyin, whatever their keys say.
      for (const [platform, touches] of APPLE)
        expect(on(platform, touches, () => compose('con', ''))).toBe(false);
      expect(on('Linux armv8l', 5, () => compose('con', ''))).toBe(true);
    });
  });

  it('does nothing at all while it is off', () => {
    const t = open(false, 'console ');
    const sync = jest.spyOn(t.core.completions, 'sync');
    t.type('co');
    t.list.afterSnapshot();
    t.list.show();
    expect(t.event()).toBeUndefined();
    expect(sync).not.toHaveBeenCalled();
    expect(t.list.accept(-1)).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('turned off with an open list and a request under way, it closes both', () => {
    const t = open({ provider: () => null }, 'console ');
    t.type('co');
    jest.advanceTimersByTime(100);
    expect(t.event()?.open).toBe(true);
    t.list.configure(completionOptions(false, true));
    expect(t.event()?.open).toBe(false);
    expect(t.requests.map((r) => r.id)).toEqual([expect.any(Number), 0]);
  });

  // A strip has no highlight, so an app could mark nothing in a list that began as one.
  it('closes an open list when the app begins or ends to draw it, until the next letter', () => {
    const strip: StyledCompletionOptions = { display: 'strip' };
    const own: StyledCompletionOptions = { display: 'none' };
    for (const [before, after] of [
      [strip, own],
      [own, strip],
    ] as const) {
      const t = open(before, 'console ', true);
      t.type('co');
      expect(t.event()?.open).toBe(true);
      t.list.configure(completionOptions({ ...before, labels: { empty: 'Nothing' } }, true));
      expect(t.list.open).toBe(true);
      t.list.configure(completionOptions(after, true));
      expect(t.event()?.open).toBe(false);
      t.type('n');
      expect(t.event()?.open).toBe(true);
      expect(t.list.current?.strip).toBe(after === strip);
      if (after === own) {
        t.list.select(-1);
        expect(t.event()?.selected).toBe(-1);
      }
    }
  });

  it.each([
    [
      'turned off',
      (t: ReturnType<typeof open>) => t.list.configure(completionOptions(false, true)),
    ],
    ['closed', (t: ReturnType<typeof open>) => t.list.close()],
    [
      'turned off and closed',
      (t: ReturnType<typeof open>) => {
        t.list.configure(completionOptions(false, true));
        t.list.close();
      },
    ],
  ])('%s, it leaves no timer that would read the core of another editor', (_name, end) => {
    const t = open(never);
    t.type('co');
    expect(jest.getTimerCount()).toBe(1);
    end(t);
    expect(jest.getTimerCount()).toBe(0);
    t.core.close();
  });

  it('closed before the frame after it was turned off, it still tells the app once that the list is gone', () => {
    const t = open({}, 'console ');
    t.type('co');
    expect(t.event()?.open).toBe(true);
    t.events.length = 0;
    t.list.configure(completionOptions(false, true));
    expect(t.events).toEqual([]);
    t.list.close();
    t.core.close();
    expect(t.events).toMatchObject([{ open: false, rows: [] }]);
    t.list.close();
    t.list.report();
    expect(t.events).toHaveLength(1);
    // One that was told already hears nothing more.
    const told = open({}, 'console ');
    told.type('co');
    told.event();
    told.list.configure(completionOptions(false, true));
    expect(told.event()?.open).toBe(false);
    told.events.length = 0;
    told.list.close();
    expect(told.events).toEqual([]);
  });

  it('closed, it stops the timer, ends the request and tells the app that the list is gone', () => {
    const t = open({ provider: () => null }, 'console ');
    t.type('co');
    jest.advanceTimersByTime(100);
    t.event();
    t.type('x');
    t.type(' co');
    const before = t.requests.length;
    t.events.length = 0;
    t.list.close();
    expect(jest.getTimerCount()).toBe(0);
    t.core.close();
    jest.advanceTimersByTime(1000);
    expect(t.requests).toHaveLength(before);
    expect(t.events).toMatchObject([{ open: false }]);
    t.answer(t.requests[0]?.id ?? 0, [{ label: 'late' }]);
    t.list.afterInput(true);
    t.list.report();
    expect(t.events).toHaveLength(1);
  });
});

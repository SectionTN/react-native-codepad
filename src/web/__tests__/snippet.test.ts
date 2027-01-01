import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import { ROOT } from '../../../tests/web/core';
import type { CompletionDisplay } from '../../completionStyle';
import type { SnippetEvent } from '../../types';
import type { EditorCore } from '../core/EditorCore';
import type { SnippetState } from '../core/Snippets';
import { snippetKey } from '../input/keys';
import { SnippetController, snippetChip } from '../SnippetController';
import { stopBoxes, stopColors } from '../stops';

type Named = { name: string };
type Shown = { start: number; end: number; hasPrevious: boolean; last: boolean };
// The rules every platform draws and works by.
const { keys, chip, looks, events } = JSON.parse(
  readFileSync(join(ROOT, 'tests/vectors/views/snippet.json'), 'utf8'),
) as {
  keys: (Named & { key: string; with?: string[]; composing?: boolean; does: string | null })[];
  chip: (Named & {
    active: boolean;
    last?: boolean;
    display: CompletionDisplay;
    docked: boolean;
    list: 'popup' | 'strip' | null;
    says: string | null;
  })[];
  looks: (Named & { flags: string[]; fill: boolean; line: boolean })[];
  events: (Named & { frames: { snippet: Shown | null; sends?: boolean }[] })[];
};

describe('a key while a snippet goes on', () => {
  it.each(keys)('$name', ({ key, with: held = [], composing = false, does }) => {
    const pressed = {
      key,
      shiftKey: held.includes('shift'),
      altKey: held.includes('alt'),
      ctrlKey: held.includes('ctrl'),
      metaKey: held.includes('meta'),
      isComposing: composing,
    };
    expect(snippetKey(pressed)).toBe(does);
    // What browsers send for a key a composition takes.
    expect(snippetKey({ ...pressed, keyCode: 229 })).toBeNull();
  });
});

describe('the chip on the keyboard', () => {
  it.each(chip)('$name', ({ active, last = false, display, docked, list, says }) => {
    expect(snippetChip({ active, nextIsLast: last }, display, docked, list)).toBe(says);
  });
});

describe('the box behind a stop', () => {
  it.each(looks)('$name', ({ flags, fill, line }) => {
    const has = (flag: string) => flags.includes(flag);
    const range = { start: 4, end: has('empty') ? 4 : 5 };
    const stop = { range, current: has('current'), copy: has('copy'), last: has('last') };
    expect(stopColors(stop, '#102030')).toEqual({
      fill: fill ? '#10203017' : null,
      line: line ? '#10203059' : null,
    });
  });

  it('keeps the share of a foreground that is half clear', () => {
    const range = { start: 0, end: 1 };
    const stop = { range, current: true, copy: false, last: false };
    expect(stopColors(stop, 'rgba(255, 255, 255, 0.5)')).toEqual({
      fill: '#ffffff0b',
      line: '#ffffff2d',
    });
  });

  const text = { top: 2, bottom: 18 };
  const rect = (left: number, top: number, right: number, bottom: number) => ({
    left,
    top,
    right,
    bottom,
  });

  it('is one box a row, whatever colors its text has, and 1 larger on each side', () => {
    const rects = [
      rect(40, 102, 56, 118),
      rect(56, 102, 80, 118),
      rect(10, 122, 30, 138),
      rect(30, 122, 34, 138),
    ];
    expect(stopBoxes(rects, rect(10, 100, 210, 140), 20, text)).toEqual([
      { left: 29, top: 1, width: 42, height: 18 },
      { left: -1, top: 21, width: 26, height: 18 },
    ]);
  });

  it('leaves out what stands between two parts of a stop in mixed directions', () => {
    const rects = [rect(10, 102, 30, 118), rect(60, 102, 90, 118)];
    expect(stopBoxes(rects, rect(10, 100, 210, 120), 20, text)).toEqual([
      { left: -1, top: 1, width: 22, height: 18 },
      { left: 49, top: 1, width: 32, height: 18 },
    ]);
  });

  it('is 2 wide for an empty stop, and ends where the row of a wrapped line does', () => {
    const line = rect(10, 100, 210, 140);
    expect(stopBoxes([rect(50, 122, 50, 138)], line, 20, text)).toEqual([
      { left: 39, top: 21, width: 2, height: 18 },
    ]);
    // The space a row ends with hangs over the edge.
    expect(stopBoxes([rect(190, 102, 218, 118)], line, 20, text)).toEqual([
      { left: 179, top: 1, width: 22, height: 18 },
    ]);
  });

  it('stays in its row where rows are lower than the letters', () => {
    const [box] = stopBoxes([rect(10, 98, 30, 114)], rect(10, 100, 210, 112), 12, {
      top: -2,
      bottom: 14,
    });
    expect(box).toEqual({ left: -1, top: 0, width: 22, height: 12 });
  });
});

describe('the event of a snippet', () => {
  // A core that only says where the snippet is, and counts how often it is asked.
  function open(listens = true) {
    const sent: (SnippetEvent | null)[] = [];
    const core = { asked: 0, now: null as Shown | null, listens };
    const snippets = {
      get state(): SnippetState {
        core.asked++;
        const { start = 0, end = 0, hasPrevious = false, last = false } = core.now ?? {};
        const range = { start, end };
        return { active: core.now !== null, hasPrevious, nextIsLast: last, range, version: 1 };
      },
    };
    const controller = new SnippetController({ snippets } as unknown as EditorCore, () =>
      core.listens ? (e) => sent.push(e) : undefined,
    );
    return { core, controller, sent };
  }

  it.each(events)('$name', ({ frames }) => {
    const { core, controller, sent } = open();
    for (const { snippet, sends = false } of frames) {
      core.now = snippet;
      controller.sync(snippet !== null);
      controller.report();
      if (!sends) expect(sent).toEqual([]);
      else if (!snippet) expect(sent).toEqual([null]);
      else {
        const { start, end, hasPrevious, last } = snippet;
        expect(sent).toEqual([{ range: { start, end }, hasPrevious, last }]);
      }
      sent.length = 0;
    }
  });

  it('asks the core nothing until something is accepted, and nothing again once it ended', () => {
    const { core, controller } = open();
    for (let i = 0; i < 3; i++) {
      controller.sync();
      controller.report();
    }
    expect(core.asked).toBe(0);
    core.now = { start: 0, end: 1, hasPrevious: false, last: false };
    controller.sync(true);
    core.now = null;
    controller.sync();
    const { asked } = core;
    controller.sync();
    expect(core.asked).toBe(asked);
  });

  it('tells an app that began to listen later, and one whose editor goes away', () => {
    const { core, controller, sent } = open(false);
    core.now = { start: 2, end: 3, hasPrevious: false, last: true };
    controller.sync(true);
    controller.report();
    expect(sent).toEqual([]);
    core.listens = true;
    controller.report();
    expect(sent).toEqual([{ range: { start: 2, end: 3 }, hasPrevious: false, last: true }]);
    controller.close();
    controller.close();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toBeNull();
  });
});

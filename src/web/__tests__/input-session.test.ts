import { describe, expect, test } from '@jest/globals';
import { builtCore, loadCore } from '../../../tests/web/core';
import { packAnswer } from '../../completions';
import { CompletionFlags } from '../core/Completions';
import { EditorCore, type EditorSettings } from '../core/EditorCore';
import { type InputLike, type TextareaState, WebInputSession } from '../input/WebInputSession';
import { WINDOW_CAP } from '../input/window';

const dir = builtCore('lib/web', 'yarn build:web');
const run = dir ? test : test.skip;

async function open(text: string, caret: number, settings: Partial<EditorSettings> = {}) {
  const core = new EditorCore(await loadCore(dir as string), text);
  core.settings = { ...core.settings, ...settings };
  core.setClock(1000);
  core.setSelection(caret, caret);
  const s = new WebInputSession(core, (edit) => edit());
  s.sync();
  return { core, s };
}

const ta = (value: string, start: number, end = start): TextareaState => ({ value, start, end });
const typed = (data: string): InputLike => ({ inputType: 'insertText', data, isComposing: false });
const composed = (data: string): InputLike => ({
  inputType: 'insertCompositionText',
  data,
  isComposing: true,
});
const back: InputLike = { inputType: 'deleteContentBackward', data: null, isComposing: false };
const enter: InputLike = { inputType: 'insertLineBreak', data: null, isComposing: false };

// Types one character the way a browser reports it, from the textarea before to the textarea after.
function type(s: WebInputSession, before: TextareaState, after: TextareaState, data: string) {
  s.beforeInput(before);
  return s.input(typed(data), after);
}

run('a typed ( closes the pair and asks for a new window', async () => {
  const { core, s } = await open('', 0);
  expect(type(s, ta('', 0), ta('(', 1), '(')).toEqual(ta('()', 1));
  expect(core.text()).toBe('()');
  expect(core.selection).toEqual({ anchor: 1, head: 1 });
});

run('Enter keeps the indent', async () => {
  const { core, s } = await open('  a', 3);
  s.beforeInput(ta('  a', 3));
  s.input(enter, ta('  a\n', 4));
  expect(core.text()).toBe('  a\n  ');
  expect(core.selection.head).toBe(6);
});

run('Enter before an existing newline lands at the caret', async () => {
  const { core, s } = await open('a\nb', 1, { autoIndent: false });
  s.beforeInput(ta('a\nb', 1));
  s.input(enter, ta('a\n\nb', 2));
  expect(core.text()).toBe('a\n\nb');
  expect(core.selection.head).toBe(2);
});

run('Backspace inside an auto-closed pair deletes both', async () => {
  const { core, s } = await open('', 0);
  type(s, ta('', 0), ta('(', 1), '(');
  s.beforeInput(ta('()', 1));
  s.input(back, ta(')', 0));
  expect(core.text()).toBe('');
});

// The core starts a new undo step at a word boundary, as native does, so the emoji is a step of its own.
run('a typed emoji goes in whole and one undo takes it out whole', async () => {
  const { core, s } = await open('', 0);
  type(s, ta('', 0), ta('a', 1), 'a');
  type(s, ta('a', 1), ta('a😀', 3), '😀');
  expect(core.text()).toBe('a😀');
  expect(core.selection).toEqual({ anchor: 3, head: 3 });
  core.undo();
  expect(core.text()).toBe('a');
});

run('Backspace after an emoji removes both units', async () => {
  const { core, s } = await open('a😀', 3);
  s.beforeInput(ta('a😀', 3));
  s.input(back, ta('a', 1));
  expect(core.text()).toBe('a');
  expect(core.selection).toEqual({ anchor: 1, head: 1 });
});

run('a composed word undoes in one step', async () => {
  const { core, s } = await open('ab', 2);
  s.compositionStart(ta('ab', 2));
  s.beforeInput(ta('ab', 2));
  expect(s.input(composed('k'), ta('abk', 3))).toBeNull();
  s.beforeInput(ta('abk', 2, 3));
  expect(s.input(composed('か'), ta('abか', 3))).toBeNull();
  expect(s.composing).toEqual({ start: 2, end: 3 });
  s.compositionEnd();
  expect(s.composing).toBeNull();
  core.undo();
  expect(core.text()).toBe('ab');
});

run(
  'an input with no change after compositionend leaves the composition one undo away',
  async () => {
    const { core, s } = await open('ab', 2);
    s.compositionStart(ta('ab', 2));
    s.beforeInput(ta('ab', 2));
    s.input(composed('か'), ta('abか', 3));
    s.compositionEnd();
    s.beforeInput(ta('abか', 3));
    s.input(typed('か'), ta('abか', 3));
    core.undo();
    expect(core.text()).toBe('ab');
  },
);

run('a quote typed inside a composition does not auto-close', async () => {
  const { core, s } = await open('', 0);
  s.compositionStart(ta('', 0));
  expect(s.input(composed("don'"), ta("don'", 4))).toBeNull();
  expect(core.text()).toBe("don'");
});

run('typing over a selection longer than the window replaces all of it', async () => {
  const { core, s } = await open('a'.repeat(20000), 0);
  core.selectAll();
  const window = s.sync() as TextareaState;
  expect(window.value.length).toBeLessThanOrEqual(WINDOW_CAP);
  expect([window.start, window.end]).toEqual([0, window.value.length]);
  s.beforeInput(window);
  s.input(typed('x'), ta('x', 1));
  expect(core.text()).toBe('x');
});

run('a ref edit during a composition ends it', async () => {
  const { core, s } = await open('ab', 2);
  s.compositionStart(ta('ab', 2));
  s.input(composed('か'), ta('abか', 3));
  s.external();
  core.replace(0, 0, 'Z');
  expect(s.composing).toBeNull();
  expect(s.sync()).toEqual(ta('Zabか', 4));
  core.undo();
  expect(core.text()).toBe('abか');
});

run('blur mid-composition keeps the text and closes the group', async () => {
  const { core, s } = await open('ab', 2);
  s.compositionStart(ta('ab', 2));
  s.input(composed('か'), ta('abか', 3));
  s.finishComposition();
  type(s, ta('abか', 3), ta('abかx', 4), 'x');
  core.undo();
  expect(core.text()).toBe('abか');
});

run('the browser echoing a clamped select all leaves the whole document selected', async () => {
  const text = 'x'
    .repeat(40)
    .concat('\n')
    .repeat(Math.ceil((WINDOW_CAP * 3) / 41));
  const { core, s } = await open(text, 0);
  core.selectAll();
  const written = s.sync() as TextareaState;
  expect(s.selectionChange(written)).toBeNull();
  expect(core.selection).toEqual({ anchor: 0, head: core.length });
});

const paste: InputLike = { inputType: 'insertFromPaste', data: null, isComposing: false };

run('a pasted ( and a pasted newline stay literal', async () => {
  const { core, s } = await open('  a', 3);
  s.beforeInput(ta('  a', 3));
  s.input(paste, ta('  a(', 4));
  expect(core.text()).toBe('  a(');
  s.beforeInput(ta('  a(', 4));
  s.input(paste, ta('  a(\n', 5));
  expect(core.text()).toBe('  a(\n');
});

run('typing over a selection starting before the window puts the caret after it', async () => {
  const { core, s } = await open('a'.repeat(50000), 0);
  core.setSelection(1000, 21000);
  const w = s.sync() as TextareaState;
  expect(s.windowStart).toBeGreaterThan(1000);
  s.beforeInput(w);
  s.input(typed('x'), ta(`x${w.value.slice(w.end)}`, 1));
  expect(core.text()).toBe(`${'a'.repeat(1000)}x${'a'.repeat(29000)}`);
  expect(core.selection).toEqual({ anchor: 1001, head: 1001 });
});

run('a caret moved away and back to where sync put it is followed', async () => {
  const { core, s } = await open('abc', 2);
  s.selectionChange(ta('abc', 1));
  expect(core.selection.head).toBe(1);
  s.selectionChange(ta('abc', 2));
  expect(core.selection.head).toBe(2);
});

run(
  'an input sent after compositionend maps onto the window the textarea still holds',
  async () => {
    const text = ['a', 'b', 'c'].map((c) => c.repeat(6000)).join('\n');
    const { core, s } = await open(text, 0);
    core.setSelection(core.lineStart(1) + 3000, core.lineStart(2) + 3000);
    const w = s.sync() as TextareaState;
    s.compositionStart(w);
    const after = ta(`${w.value.slice(0, w.start)}X${w.value.slice(w.end)}`, w.start + 1);
    s.beforeInput(w);
    s.input(composed('X'), after);
    s.compositionEnd();
    const committed = core.text();
    s.beforeInput(after);
    s.input(typed('X'), after);
    expect(core.text()).toBe(committed);
  },
);

describe('in a linked placeholder behind one with the same number', () => {
  // f(aa, aa) with the caret behind the second aa, whose letters go into the first too.
  async function inCopy() {
    const { core, s } = await open('', 0);
    core.completions.configure({
      enabled: true,
      builtIn: false,
      provider: true,
      triggerCharacters: '',
      minLength: 1,
    });
    core.typeText('f');
    const { request } = core.completions.sync(0, CompletionFlags.Typed);
    core.completions.request(request);
    const { items, text } = packAnswer([
      { label: 'f', insertText: `f(\${1:aa}, $1);`, snippet: true },
    ]);
    core.completions.answer(request, items, text, false);
    core.completions.sync(0, 0);
    expect(core.completions.accept()).toBe(true);
    core.setSelection(8, 8);
    expect(s.sync()).toEqual(ta('f(aa, aa);', 8));
    return { core, s };
  }

  run('Backspace keeps the caret where the letter was', async () => {
    const { core, s } = await inCopy();
    s.beforeInput(ta('f(aa, aa);', 8));
    expect(s.input(back, ta('f(aa, a);', 7))).toEqual(ta('f(a, a);', 6));
    expect(core.snippets.state).toMatchObject({ active: true, range: { start: 5, end: 6 } });
  });

  run('Delete does too', async () => {
    const { core, s } = await inCopy();
    core.setSelection(6, 6);
    s.sync();
    s.beforeInput(ta('f(aa, aa);', 6));
    const forward = { inputType: 'deleteContentForward', data: null, isComposing: false };
    expect(s.input(forward, ta('f(aa, a);', 6))).toEqual(ta('f(a, a);', 5));
  });

  run('a word put in at once keeps the caret behind it', async () => {
    const { s } = await inCopy();
    s.beforeInput(ta('f(aa, aa);', 8));
    expect(s.input(typed('bcd'), ta('f(aa, aabcd);', 11))).toEqual(ta('f(aabcd, aabcd);', 14));
  });

  run('a word put in over the selected one does too', async () => {
    const { core, s } = await inCopy();
    core.setSelection(6, 8);
    s.sync();
    s.beforeInput(ta('f(aa, aa);', 6, 8));
    expect(s.input(typed('b'), ta('f(aa, b);', 7))).toEqual(ta('f(b, b);', 6));
    core.setSelection(5, 6);
    s.sync();
    s.beforeInput(ta('f(b, b);', 5, 6));
    expect(s.input(typed('cde'), ta('f(b, cde);', 8))).toEqual(ta('f(cde, cde);', 10));
  });

  run(
    'a word that was composed goes into the one in front at its end, and the textarea follows',
    async () => {
      const { core, s } = await inCopy();
      s.compositionStart(ta('f(aa, aa);', 8));
      s.beforeInput(ta('f(aa, aa);', 8));
      expect(s.input(composed('bc'), ta('f(aa, aabc);', 10))).toBeNull();
      expect(core.text()).toBe('f(aa, aabc);');
      expect(s.compositionEnd()).toEqual(ta('f(aabc, aabc);', 12));
      expect(core.text()).toBe('f(aabc, aabc);');
      // What a browser still sends of the composition changes nothing.
      s.beforeInput(ta('f(aabc, aabc);', 12));
      s.input(composed('bc'), ta('f(aabc, aabc);', 12));
      expect([core.text(), core.selection.head]).toEqual(['f(aabc, aabc);', 12]);
    },
  );

  run('the end of a composition that changes no other text writes nothing', async () => {
    const { s } = await open('ab', 2);
    s.compositionStart(ta('ab', 2));
    s.input(composed('c'), ta('abc', 3));
    expect(s.compositionEnd()).toBeNull();
    expect(s.compositionEnd()).toBeNull();
  });
});

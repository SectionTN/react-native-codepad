// The read-only web editor in Chromium and WebKit: yarn prepare, yarn build:web, cpp/web/build.sh --test and
// yarn build:web-grammars first.
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { chromium, webkit } from 'playwright';
import { copyAssets, serve } from './harness/serve.mjs';

const KEYWORD = 'rgb(207, 34, 46)';

let server;
let base;

before(async () => {
  ({ server, base } = await serve('build/web-e2e', (out) => {
    copyAssets(path.join(out, 'ok'));
    copyAssets(path.join(out, 'missing'));
    rmSync(path.join(out, 'missing/codepad/python.wasm'));
    // The core with the test hooks, from cpp/web/build.sh --test.
    copyAssets(path.join(out, 'test'), 'build/web-test');
  }));
});

after(() => server.close());

for (const engine of [chromium, webkit]) {
  describe(engine.name(), () => {
    let browser;
    before(async () => {
      // Chromium keeps its scrollbars, so a test can see the space they take as on Windows and Linux.
      browser = await engine.launch(
        engine === chromium ? { ignoreDefaultArgs: ['--hide-scrollbars'] } : {},
      );
    });
    after(() => browser.close());

    async function open(assets = 'ok') {
      const page = await browser.newPage();
      page.setDefaultTimeout(10000);
      const warnings = [];
      const errors = [];
      page.on('console', (m) => m.type() === 'warning' && warnings.push(m.text()));
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(
        `${base}/tests/web/harness/index.html?assets=/build/web-e2e/${assets}/codepad/`,
      );
      await page.waitForFunction(() => window.ready === true);
      return { page, warnings, errors };
    }

    // An editor on host id, kept as window.views[id], with its text drawn.
    async function editor(page, id, text, options = {}) {
      await page.evaluate(
        async ([id, text, options]) => {
          const { EditorView, loadCore, until } = window.codepad;
          const view = new EditorView(document.getElementById(id), await loadCore(), text);
          view.setOptions(options);
          window.views = { ...window.views, [id]: view };
          await until(() => document.querySelector(`#${id} [data-line="0"]`));
        },
        [id, text, options],
      );
    }

    // Clicks the left edge of a column in a drawn line.
    async function clickAt(page, id, line, column) {
      const { x, y } = await pointAt(page, id, line, column);
      await page.mouse.click(x, y);
    }

    // The page point just right of a column's left edge in a drawn line.
    async function pointAt(page, id, line, column) {
      await page.waitForSelector(`#${id} [data-line="${line}"]`, { state: 'attached' });
      return page.evaluate(
        ([id, line, column]) => {
          const el = document.querySelector(`#${id} [data-line="${line}"]`);
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          let at = 0;
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (column <= at + node.data.length) {
              const range = document.createRange();
              range.setStart(node, column - at);
              range.setEnd(node, column - at);
              const r = range.getBoundingClientRect();
              return { x: r.left + 1, y: r.top + r.height / 2 };
            }
            at += node.data.length;
          }
          const r = el.getBoundingClientRect();
          return { x: r.right + 4, y: r.top + r.height / 2 };
        },
        [id, line, column],
      );
    }

    const selectionOf = (page, id) =>
      page.evaluate((id) => {
        const { anchor, head } = window.views[id].core.selection;
        return [anchor, head];
      }, id);

    // Presses at one column, moves to each point in turn and releases, with the click count of the press.
    async function dragThrough(page, from, points, clickCount = 1) {
      await page.mouse.move(from.x, from.y);
      for (let n = 1; n < clickCount; n++) {
        await page.mouse.down({ clickCount: n });
        await page.mouse.up({ clickCount: n });
      }
      await page.mouse.down({ clickCount });
      const seen = [];
      for (const p of points) {
        await page.mouse.move(p.x, p.y, { steps: 4 });
        seen.push(await selectionOf(page, 'a'));
      }
      await page.mouse.up({ clickCount });
      return seen;
    }

    const textOf = (page, id) => page.evaluate((id) => window.views[id].core.text(), id);
    const visible = (page, selector) =>
      page.evaluate((s) => {
        const el = document.querySelector(s);
        return !!el && el.style.display !== 'none' && el.getBoundingClientRect().width > 0;
      }, selector);

    // Starts a composition of text at the caret: the browser's own IME in Chromium, dispatched events in WebKit.
    async function compose(page, id, text) {
      if (engine === chromium) {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Input.imeSetComposition', {
          text,
          selectionStart: text.length,
          selectionEnd: text.length,
        });
        return cdp;
      }
      await page.evaluate(
        ([id, text]) => {
          const ta = document.querySelector(`#${id} textarea`);
          const at = ta.selectionStart;
          ta.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
          ta.value = ta.value.slice(0, at) + text + ta.value.slice(at);
          ta.setSelectionRange(at + text.length, at + text.length);
          ta.dispatchEvent(
            new InputEvent('input', {
              inputType: 'insertCompositionText',
              data: text,
              isComposing: true,
            }),
          );
        },
        [id, text],
      );
      return null;
    }

    async function commit(page, id, cdp, composed, text) {
      if (cdp) return cdp.send('Input.insertText', { text });
      await page.evaluate(
        ([id, composed, text]) => {
          const ta = document.querySelector(`#${id} textarea`);
          const end = ta.selectionStart;
          ta.value = ta.value.slice(0, end - composed.length) + text + ta.value.slice(end);
          const at = end - composed.length + text.length;
          ta.setSelectionRange(at, at);
          ta.dispatchEvent(
            new InputEvent('input', {
              inputType: 'insertCompositionText',
              data: text,
              isComposing: true,
            }),
          );
          ta.dispatchEvent(new CompositionEvent('compositionend', { data: text }));
        },
        [id, composed, text],
      );
    }

    test('a click places the caret and typing inserts there', async () => {
      const { page, errors } = await open();
      await editor(page, 'a', 'abcdef\nghijkl\n');
      await clickAt(page, 'a', 1, 3);
      await page.keyboard.type('xy');
      assert.equal(await textOf(page, 'a'), 'abcdef\nghixyjkl\n');
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('Enter splits the line and Backspace joins it again', async () => {
      const { page } = await open();
      await editor(page, 'a', 'ab', { autoIndent: false });
      await clickAt(page, 'a', 0, 1);
      await page.keyboard.press('Enter');
      assert.equal(await textOf(page, 'a'), 'a\nb');
      await page.keyboard.press('Backspace');
      assert.equal(await textOf(page, 'a'), 'ab');
      await page.close();
    });

    test('a composition shows its underline then commits', async () => {
      const { page, errors } = await open();
      await editor(page, 'a', 'ab');
      await clickAt(page, 'a', 0, 2);
      const cdp = await compose(page, 'a', 'か');
      await page.waitForFunction(() => window.views.a.core.text() === 'abか');
      await page.evaluate(() => window.codepad.frames(2));
      assert.equal(await visible(page, '#a [data-composing]'), true);
      await commit(page, 'a', cdp, 'か', '蚊');
      await page.waitForFunction(() => window.views.a.core.text() === 'ab蚊');
      await page.evaluate(() => window.codepad.frames(2));
      assert.equal(await visible(page, '#a [data-composing]'), false);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('clicking elsewhere mid-composition leaves no underline', async () => {
      const { page } = await open();
      await editor(page, 'a', 'ab\ncd');
      await clickAt(page, 'a', 0, 2);
      await compose(page, 'a', 'か');
      await page.waitForFunction(() => window.views.a.core.text() === 'abか\ncd');
      await clickAt(page, 'a', 1, 1);
      await page.evaluate(() => window.codepad.frames(2));
      assert.equal(await visible(page, '#a [data-composing]'), false);
      assert.equal(await textOf(page, 'a'), 'abか\ncd');
      await page.close();
    });

    test('readOnly keeps the text and still places the caret', async () => {
      const { page } = await open();
      await editor(page, 'a', 'abc', { readOnly: true });
      await clickAt(page, 'a', 0, 1);
      await page.keyboard.type('x');
      assert.equal(await textOf(page, 'a'), 'abc');
      assert.equal(await page.evaluate(() => window.views.a.core.selection.head), 1);
      await page.close();
    });

    test('onChange comes in the order of the changes when its listener edits, and at once for its own last one', async () => {
      const { page, errors } = await open();
      await editor(page, 'a', 'one two one two one\n');
      const out = await page.evaluate(async () => {
        const view = window.views.a;
        const { core } = view;
        const seen = { rebuilt: core.text(), origins: [] };
        let edits = 0;
        let during = null;
        view.setOptions({
          onChange: (c) => {
            seen.rebuilt =
              seen.rebuilt.slice(0, c.start) +
              c.inserted +
              seen.rebuilt.slice(c.start + c.removedLength);
            seen.origins.push(`${c.revision} ${c.inserted}`);
            if (edits++ === 0) view.apply(() => core.replace(0, 0, '# '));
            if (c.inserted === 'end') {
              view.apply(() => core.replace(0, 0, 'last '));
              // Nothing of the batch was left, so the listener hears of its own edit before it goes on.
              during = seen.origins.at(-1);
            }
          },
        });
        await view.setSearch({ text: 'one', regex: false, caseSensitive: true, wholeWord: false });
        const before = core.revision;
        await view.replaceAll('three');
        const batch = seen.rebuilt === core.text();
        view.apply(() => core.insertText('end'));
        const revisions = seen.origins.map((one) => Number(one.split(' ')[0]) - before);
        return { batch, same: seen.rebuilt === core.text(), revisions, during, text: core.text() };
      });
      assert.equal(out.batch, true, 'after a batch');
      assert.equal(out.same, true, 'after one change');
      // The edit made at the first of the three is the fourth.
      assert.deepEqual(out.revisions, [1, 2, 3, 4, 5, 6]);
      assert.match(out.during, / last $/);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('the whole text is told once for each edit, after its changes, and once more only for an edit of a listener', async () => {
      const { page, errors } = await open();
      await editor(page, 'a', 'one two one two one\n');
      const out = await page.evaluate(async () => {
        const view = window.views.a;
        const { core } = view;
        const seen = [];
        let edits = { onChange: 0, onText: 0 };
        const edit = (from, text) => {
          if (edits[from]-- > 0) view.apply(() => core.replace(0, 0, text));
        };
        view.setOptions({
          onChange: (c) => {
            seen.push(c.inserted);
            edit('onChange', '#');
          },
          onText: () => {
            seen.push(`text ${core.text().trim()}`);
            edit('onText', '!');
          },
          onSelection: (_anchor, head, revision) => seen.push(`caret ${head} ${revision - first}`),
        });
        let first = core.revision;
        await view.setSearch({ text: 'one', regex: false, caseSensitive: true, wholeWord: false });
        await view.replaceAll('1');
        const all = seen.splice(0).filter((event) => !event.startsWith('caret'));
        first = core.revision;
        view.apply(() => core.setSelection(0, 0));
        seen.length = 0;
        edits = { onChange: 1, onText: 0 };
        view.apply(() => core.insertText('a'));
        const inChange = seen.splice(0);
        first = core.revision;
        edits = { onChange: 0, onText: 1 };
        view.apply(() => core.insertText('b'));
        return { all, inChange, inText: seen };
      });
      assert.deepEqual(out.all, ['1', '1', '1', 'text 1 two 1 two 1']);
      assert.deepEqual(out.inChange, ['a', 'text #a1 two 1 two 1', 'caret 1 1', '#', 'caret 2 2']);
      assert.deepEqual(out.inText, [
        'b',
        'text #ab1 two 1 two 1',
        'caret 3 1',
        '!',
        'text !#ab1 two 1 two 1',
        'caret 4 2',
      ]);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('the last onSelectionChange is the newest when a listener edits', async () => {
      const { page, errors } = await open();
      await editor(page, 'a', 'one one\n');
      const out = await page.evaluate(async () => {
        const view = window.views.a;
        const { core } = view;
        const seen = [];
        const edit = (text) => view.apply(() => core.replace(0, 0, text));
        let first = core.revision;
        let edits = 1;
        view.setOptions({
          onChange: (c) => {
            seen.push(`change ${c.revision - first}`);
            if (edits-- > 0) edit('>>');
          },
          onSelection: (_anchor, head, revision) => {
            seen.push(`caret ${head} ${revision - first}`);
            if (head === 4) edit('#');
          },
        });
        view.apply(() => core.setSelection(1, 1));
        view.apply(() => core.insertText('q'));
        const one = seen.splice(0);
        await view.setSearch({ text: 'one', regex: false, caseSensitive: true, wholeWord: false });
        first = core.revision;
        edits = 1;
        await view.replaceAll('three');
        const batch = seen.filter((event) => event.startsWith('caret'));
        return {
          one,
          last: batch.at(-1),
          head: core.selection.head,
          revision: core.revision - first,
        };
      });
      assert.deepEqual(out.one, [
        'caret 1 0',
        'change 1',
        'caret 2 1',
        'change 2',
        'caret 4 2',
        'change 3',
        'caret 5 3',
      ]);
      assert.equal(out.last, `caret ${out.head} ${out.revision}`);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('many edits in one turn keep no lines without a language, and with one only those that show colors', async () => {
      const { page } = await open();
      await editor(page, 'a', 'const a = 1;\n'.repeat(3000));
      const edit = (n) =>
        page.evaluate((n) => {
          const view = window.views.a;
          const { core } = view;
          for (let line = 0; line < n; line++) {
            const at = core.lineStart(line);
            view.apply(() => core.replace(at, at, 'x'));
          }
          return view.kept?.spans.size ?? 0;
        }, n);
      assert.equal(await edit(1000), 0);
      const kept = await page.evaluate(async () => {
        const view = window.views.a;
        view.setLanguage('javascript');
        await window.codepad.until(() => document.querySelector('#a [data-line="0"] span'));
        const { m } = view;
        const pump = m._cpw_pump;
        m._cpw_pump = () => 1;
        view.apply(() => view.core.replace(0, 0, 'y'));
        const first = view.kept.spans;
        view.apply(() => view.core.replace(0, 0, 'z'));
        const same = view.kept.spans === first;
        const off = () => view.setLanguage('');
        window.off = () => {
          m._cpw_pump = pump;
          off();
          return view.kept;
        };
        return same;
      });
      assert.equal(kept, true, 'written in place');
      const size = await edit(1000);
      const drawn = await page.evaluate(() => window.views.a.cache.size);
      assert.ok(size > 0 && size <= drawn, `${size} of ${drawn}`);
      assert.equal(await page.evaluate(() => window.off()), null, 'without the language');
      await page.close();
    });

    test('an onChange that throws keeps the edit and the sync', async () => {
      const { page, errors } = await open();
      await editor(page, 'a', '');
      await page.evaluate(() =>
        window.views.a.setOptions({
          onChange: () => {
            throw new Error('boom');
          },
        }),
      );
      await clickAt(page, 'a', 0, 0);
      await page.keyboard.type('ab');
      assert.equal(await textOf(page, 'a'), 'ab');
      assert.equal(await page.evaluate(() => document.querySelector('#a textarea').value), 'ab');
      assert.ok(
        errors.some((e) => /boom/.test(e)),
        String(errors),
      );
      await page.close();
    });

    test('only the focused editor draws a caret and takes keys', async () => {
      const { page } = await open();
      await editor(page, 'a', 'one');
      await editor(page, 'b', 'two');
      await clickAt(page, 'a', 0, 3);
      await clickAt(page, 'b', 0, 3);
      await page.keyboard.type('z');
      assert.equal(await textOf(page, 'b'), 'twoz');
      assert.equal(await textOf(page, 'a'), 'one');
      await page.evaluate(() => window.codepad.frames(2));
      assert.equal(await visible(page, '#a [data-caret]'), false);
      assert.equal(await visible(page, '#b [data-caret]'), true);
      await page.close();
    });

    test('onFocus and onBlur fire once per change', async () => {
      const { page } = await open();
      await editor(page, 'a', 'one');
      await editor(page, 'b', 'two');
      await page.evaluate(() => {
        window.counts = { focus: 0, blur: 0 };
        window.views.a.setOptions({
          onFocus: () => window.counts.focus++,
          onBlur: () => window.counts.blur++,
        });
      });
      await clickAt(page, 'a', 0, 1);
      await clickAt(page, 'a', 0, 2);
      await clickAt(page, 'b', 0, 1);
      assert.deepEqual(await page.evaluate(() => window.counts), { focus: 1, blur: 1 });
      await page.close();
    });

    test('select all then Backspace empties a file longer than the textarea window', async () => {
      const { page } = await open();
      await editor(
        page,
        'a',
        Array.from({ length: 3000 }, (_, i) => `line number ${i}`).join('\n'),
      );
      await clickAt(page, 'a', 0, 0);
      await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+a`);
      await page.evaluate(() => window.codepad.frames(3));
      await page.keyboard.press('Backspace');
      assert.equal(await textOf(page, 'a'), '');
      await page.close();
    });

    test('copy and cut after select all carry the whole document', async () => {
      const { page } = await open();
      const text = Array.from({ length: 3000 }, (_, i) => `line number ${i}`).join('\n');
      await editor(page, 'a', text);
      await clickAt(page, 'a', 0, 0);
      await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+a`);
      const result = await page.evaluate(async () => {
        await window.codepad.frames(2);
        const ta = document.querySelector('#a textarea');
        const clip = (type) => {
          const data = new DataTransfer();
          ta.dispatchEvent(
            new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true }),
          );
          return data.getData('text/plain').length;
        };
        const copied = clip('copy');
        const cut = clip('cut');
        return { copied, cut, left: window.views.a.core.length };
      });
      assert.deepEqual(result, { copied: text.length, cut: text.length, left: 0 });
      await page.close();
    });

    test('a click on a line number keeps the focus where it is', async () => {
      const { page } = await open();
      await editor(page, 'a', 'one\ntwo');
      await page.evaluate(() => {
        window.counts = { focus: 0, blur: 0 };
        window.views.a.setOptions({
          onFocus: () => window.counts.focus++,
          onBlur: () => window.counts.blur++,
        });
      });
      await clickAt(page, 'a', 0, 1);
      const { x, y } = await page.evaluate(() => {
        const host = document.getElementById('a').getBoundingClientRect();
        const line = document.querySelector('#a [data-line="1"]').getBoundingClientRect();
        return { x: host.left + 4, y: line.top + line.height / 2 };
      });
      await page.mouse.click(x, y);
      assert.deepEqual(await page.evaluate(() => window.counts), { focus: 1, blur: 0 });
      await page.close();
    });

    test('a drag selects from the press to the release', async () => {
      const { page, errors } = await open();
      await editor(page, 'a', 'abcdef\nghijkl\nmnopqr');
      const from = await pointAt(page, 'a', 0, 2);
      await dragThrough(page, from, [await pointAt(page, 'a', 2, 4)]);
      assert.deepEqual(await selectionOf(page, 'a'), [2, 18]);
      await page.keyboard.type('X');
      assert.equal(await textOf(page, 'a'), 'abXqr');
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('Shift+click extends from the anchor', async () => {
      const { page } = await open();
      await editor(page, 'a', 'abcdef\nghijkl');
      await clickAt(page, 'a', 0, 1);
      await page.keyboard.down('Shift');
      await clickAt(page, 'a', 1, 3);
      assert.deepEqual(await selectionOf(page, 'a'), [1, 10]);
      await clickAt(page, 'a', 0, 4);
      await page.keyboard.up('Shift');
      assert.deepEqual(await selectionOf(page, 'a'), [1, 4]);
      await page.close();
    });

    test('a double click selects the word and a drag after it extends by words', async () => {
      const { page } = await open();
      await editor(page, 'a', 'alpha beta gamma\ndelta');
      const from = await pointAt(page, 'a', 0, 7);
      const seen = await dragThrough(
        page,
        from,
        [from, await pointAt(page, 'a', 0, 13), await pointAt(page, 'a', 0, 2)],
        2,
      );
      assert.deepEqual(seen, [
        [6, 10],
        [6, 16],
        [10, 0],
      ]);
      await page.close();
    });

    test('a triple click selects the line with its newline and a drag after it extends by lines', async () => {
      const { page } = await open();
      await editor(page, 'a', 'one\ntwo\nthree\nfour');
      const from = await pointAt(page, 'a', 1, 1);
      const seen = await dragThrough(
        page,
        from,
        [from, await pointAt(page, 'a', 3, 2), await pointAt(page, 'a', 0, 1)],
        3,
      );
      assert.deepEqual(seen, [
        [4, 8],
        [4, 18],
        [8, 0],
      ]);
      await page.close();
    });

    test("a click left of a wrapped line's second row puts the caret at that row's start", async () => {
      const { page } = await open();
      await editor(page, 'a', 'word '.repeat(60), { softWrap: true });
      const { x, y, start } = await page.evaluate(() => {
        const el = document.querySelector('#a [data-line="0"]');
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const first = el.getBoundingClientRect().top;
        let at = 0;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          for (let i = 0; i < node.data.length; i++) {
            const range = document.createRange();
            range.setStart(node, i);
            range.setEnd(node, i + 1);
            const r = range.getBoundingClientRect();
            if (r.top >= first + r.height / 2) {
              const host = document.getElementById('a').getBoundingClientRect();
              return { x: host.left + 4, y: r.top + r.height / 2, start: at + i };
            }
          }
          at += node.data.length;
        }
        return null;
      });
      assert.ok(start > 0);
      await page.mouse.click(x, y);
      assert.deepEqual(await selectionOf(page, 'a'), [start, start]);
      await page.close();
    });

    test('a drag held below the editor autoscrolls and the selection follows', async () => {
      const { page, errors } = await open();
      await editor(page, 'a', lines(300));
      const from = await pointAt(page, 'a', 0, 1);
      const box = await page.evaluate(() => document.getElementById('a').getBoundingClientRect());
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x, box.bottom + 30, { steps: 4 });
      await page.waitForFunction(() => window.views.a.visibleLines().first > 20);
      // Read together, since the held drag scrolls about a row a frame.
      const { shown, anchor, head } = await page.evaluate(() => {
        const v = window.views.a;
        return { shown: v.visibleLines(), ...v.core.selection };
      });
      await page.mouse.up();
      const line = await page.evaluate((head) => window.views.a.core.lineAt(head), head);
      assert.equal(anchor, 1);
      assert.ok(line >= shown.last - 2 && line <= shown.last + 2, JSON.stringify({ line, shown }));
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('a drag released outside the window ends it and a later move selects nothing', async () => {
      const { page } = await open();
      await editor(page, 'a', 'abcdef\nghijkl\nmnopqr');
      const from = await pointAt(page, 'a', 0, 1);
      const to = await pointAt(page, 'a', 1, 2);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 4 });
      await page.mouse.move(to.x, -20, { steps: 2 });
      await page.mouse.up();
      const ended = await selectionOf(page, 'a');
      const later = await pointAt(page, 'a', 2, 5);
      await page.mouse.move(later.x, later.y, { steps: 4 });
      assert.deepEqual(await selectionOf(page, 'a'), ended);
      await page.close();
    });

    test('a drag over an Arabic word selects exactly its letters', async () => {
      const { page } = await open();
      await editor(page, 'a', 'abc مرحبا xyz');
      const word = await page.evaluate(() => {
        const el = document.querySelector('#a [data-line="0"]');
        const node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
        const range = document.createRange();
        range.setStart(node, 4);
        range.setEnd(node, 9);
        const r = range.getBoundingClientRect();
        return { left: r.left, right: r.right, y: r.top + r.height / 2 };
      });
      await dragThrough(page, { x: word.right - 1, y: word.y }, [{ x: word.left + 1, y: word.y }]);
      const [anchor, head] = await selectionOf(page, 'a');
      assert.deepEqual([Math.min(anchor, head), Math.max(anchor, head)], [4, 9]);
      await page.close();
    });

    test('a press during an animated scrollToLine stops it', async () => {
      const { page } = await open();
      await editor(page, 'a', lines(300));
      const at = await pointAt(page, 'a', 2, 1);
      await page.mouse.move(at.x, at.y);
      await page.evaluate(() => window.views.a.scrollToLine(250, true));
      await page.mouse.down();
      await page.mouse.up();
      const out = await page.evaluate(async () => {
        await new Promise((r) => setTimeout(r, 400));
        const scroller = document.querySelector('#a [data-scroller]');
        return { end: scroller.scrollTop, target: window.views.a.layout.rowHeight * 250 };
      });
      assert.ok(out.end < out.target * 0.9, JSON.stringify(out));
      await page.close();
    });

    test('with scrollEnabled false a drag below the page fold scrolls the page', async () => {
      const { page, errors } = await open();
      await editor(page, 'c', lines(300), { scrollEnabled: false });
      const from = await pointAt(page, 'c', 0, 1);
      const fold = await page.evaluate(() => window.innerHeight);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x, fold + 20, { steps: 4 });
      await page.waitForFunction(() => window.scrollY > 200);
      const out = await page.evaluate(() => {
        const v = window.views.c;
        const fold = [...document.querySelectorAll('#c [data-line]')].find((el) => {
          const r = el.getBoundingClientRect();
          return r.top <= window.innerHeight - 1 && r.bottom > window.innerHeight - 1;
        });
        const { anchor, head } = v.core.selection;
        return { anchor, line: v.core.lineAt(head), fold: Number(fold?.dataset.line) };
      });
      await page.mouse.up();
      assert.equal(out.anchor, 1);
      assert.ok(Math.abs(out.line - out.fold) <= 2, JSON.stringify(out));
      assert.deepEqual(errors, []);
      await page.close();
    });

    // A 400 px element under a 60 px header that scrolls host d while the window stays still, as a ScrollView on the web.
    const scrollingHost = (page) =>
      page.evaluate(() => {
        const host = document.createElement('div');
        host.id = 'sv';
        host.style.cssText =
          'position:fixed;left:0;top:60px;width:600px;height:400px;overflow-y:auto;border:6px solid gray;';
        host.innerHTML =
          '<div style="height:100px"></div><div id="d"></div><div style="height:100px"></div>';
        document.body.append(host);
      });
    // The host's content box in page coordinates, inside its border.
    const hostBox = (page) =>
      page.evaluate(() => {
        const sv = document.getElementById('sv');
        const top = sv.getBoundingClientRect().top + sv.clientTop;
        return { top, bottom: top + sv.clientHeight };
      });

    test('with scrollEnabled false inside a scrolling element a drag below its bottom scrolls that element', async () => {
      const { page, errors } = await open();
      await scrollingHost(page);
      await editor(page, 'd', lines(300), { scrollEnabled: false });
      const from = await pointAt(page, 'd', 0, 1);
      const box = await hostBox(page);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x, box.bottom + 20, { steps: 4 });
      await page.waitForFunction(() => document.getElementById('sv').scrollTop > 200);
      const out = await page.evaluate((bottom) => {
        const v = window.views.d;
        const fold = [...document.querySelectorAll('#d [data-line]')].find((el) => {
          const r = el.getBoundingClientRect();
          return r.top <= bottom - 1 && r.bottom > bottom - 1;
        });
        const { anchor, head } = v.core.selection;
        return { anchor, line: v.core.lineAt(head), fold: Number(fold?.dataset.line), y: scrollY };
      }, box.bottom);
      await page.mouse.up();
      assert.equal(out.anchor, 1);
      assert.ok(Math.abs(out.line - out.fold) <= 2, JSON.stringify(out));
      assert.equal(out.y, 0);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('with scrollEnabled false inside a scrolling element scrollToLine puts the line at its top', async () => {
      const { page } = await open();
      await scrollingHost(page);
      await editor(page, 'd', lines(300), { scrollEnabled: false });
      const out = await page.evaluate(async () => {
        window.views.d.scrollToLine(150);
        await window.codepad.frames(3);
        const line = document.querySelector('#d [data-line="150"]');
        return { lineTop: line ? line.getBoundingClientRect().top : null, y: scrollY };
      });
      const box = await hostBox(page);
      assert.ok(out.lineTop !== null && Math.abs(out.lineTop - box.top) <= 1, JSON.stringify(out));
      assert.equal(out.y, 0);
      await page.close();
    });

    test('with scrollEnabled false in a smoothly scrolling element scrollToLine jumps to the line', async () => {
      const { page } = await open();
      await scrollingHost(page);
      await editor(page, 'd', lines(300), { scrollEnabled: false });
      const out = await page.evaluate(async () => {
        const sv = document.getElementById('sv');
        sv.style.scrollBehavior = 'smooth';
        window.views.d.scrollToLine(150);
        const now = sv.scrollTop;
        await window.codepad.frames(3);
        return { now, later: sv.scrollTop };
      });
      assert.ok(out.now > 0 && out.now === out.later, JSON.stringify(out));
      await page.close();
    });

    test('with scrollEnabled false the menu hides once its selection scrolls out of the scrolling element', async () => {
      const { page } = await open();
      await scrollingHost(page);
      await editor(page, 'd', lines(300), { scrollEnabled: false });
      await longPress(page, 'd', await pointAt(page, 'd', 0, 1));
      assert.notEqual(await menuOf(page), null);
      // Line 0 goes under the 60 px header, out of the host but still inside the window.
      const shown = await page.evaluate(async () => {
        const sv = document.getElementById('sv');
        const line = document.querySelector('#d [data-line="0"]');
        sv.scrollTop += line.getBoundingClientRect().top - 20;
        await window.codepad.frames(3);
        const menu = document.querySelector('[data-codepad-menu]');
        return menu !== null && getComputedStyle(menu).display !== 'none';
      });
      assert.equal(shown, false);
      await page.close();
    });

    test('under avoidKeyboard the textarea stays above the keyboard when the selection ends under it', async () => {
      const { page } = await open();
      await editor(page, 'a', lines(14), { avoidKeyboard: true });
      const bottom = await page.evaluate(async () => {
        const v = window.views.a;
        v.focus();
        // A keyboard over all of the page but its top 100 px.
        Object.defineProperty(window.visualViewport, 'height', {
          configurable: true,
          get: () => 100,
        });
        window.visualViewport.dispatchEvent(new Event('resize'));
        await window.codepad.frames(3);
        v.apply(() => v.core.setSelection(0, v.core.text().length));
        await window.codepad.frames(3);
        return document.querySelector('#a textarea').getBoundingClientRect().bottom;
      });
      // Chrome Android scrolls the page to a focused field after every tap, so one under the keyboard moved the page.
      assert.ok(bottom <= 100, `textarea bottom at ${bottom}`);
      await page.close();
    });

    test('under avoidKeyboard the textarea stays above the keyboard when the editor runs past the window', async () => {
      const { page } = await open();
      await page.evaluate(() => {
        Object.assign(document.getElementById('a').style, {
          position: 'absolute',
          top: '56px',
          height: '900px',
        });
      });
      await editor(page, 'a', lines(60), { avoidKeyboard: true });
      const bottom = await page.evaluate(async () => {
        const v = window.views.a;
        v.focus();
        Object.defineProperty(window.visualViewport, 'height', {
          configurable: true,
          get: () => 300,
        });
        window.visualViewport.dispatchEvent(new Event('resize'));
        await window.codepad.frames(3);
        // Line 20 is drawn above what the editor's inset keeps clear, and under the keyboard.
        v.apply(() => v.core.setSelection(0, v.core.lineEnd(20)));
        await window.codepad.frames(3);
        return document.querySelector('#a textarea').getBoundingClientRect().bottom;
      });
      assert.ok(bottom <= 300, `textarea bottom at ${bottom}`);
      await page.close();
    });

    // A keyboard over all of the page but its top height px, as the existing keyboard tests stub it.
    const setKeyboard = (page, height) =>
      page.evaluate(async (height) => {
        Object.defineProperty(window.visualViewport, 'height', {
          configurable: true,
          get: () => height,
        });
        window.visualViewport.dispatchEvent(new Event('resize'));
        await window.codepad.frames(3);
      }, height);
    // The page-mode editor d in host sv, focused by a touch on a line low in the host, then a keyboard at 300 px.
    async function pageKeyboard(page, options = {}, line = 12) {
      await editor(page, 'd', lines(60), { scrollEnabled: false, avoidKeyboard: true, ...options });
      await tap(page, 'd', await pointAt(page, 'd', line, 2));
      await setKeyboard(page, 300);
    }
    // The caret's row in page coordinates, from its line's element (no soft wrap here).
    const caretRow = (page, id) =>
      page.evaluate((id) => {
        const v = window.views[id];
        const line = v.core.lineAt(v.core.selection.head);
        const r = document.querySelector(`#${id} [data-line="${line}"]`).getBoundingClientRect();
        return { top: r.top, bottom: r.top + v.layout.rowHeight, rowHeight: v.layout.rowHeight };
      }, id);
    const hostScroll = (page) => page.evaluate(() => document.getElementById('sv').scrollTop);

    test('in page mode under avoidKeyboard the page scrolls until the caret row clears the keyboard', async () => {
      const { page, errors } = await open();
      await scrollingHost(page);
      await pageKeyboard(page);
      const row = await caretRow(page, 'd');
      assert.ok(row.bottom <= 300.5 && row.bottom > 300 - row.rowHeight, JSON.stringify(row));
      assert.equal(await page.evaluate(() => scrollY), 0);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('in page mode closing the keyboard leaves a page scrolled by hand', async () => {
      const { page } = await open();
      await scrollingHost(page);
      await pageKeyboard(page);
      // The row read while drawn, scrolled out above the scroller by hand, then the keyboard closes, focus kept.
      const row = await caretRow(page, 'd');
      const before = await hostScroll(page);
      await page.evaluate(async () => {
        document.getElementById('sv').scrollTop += 400;
        await window.codepad.frames(2);
      });
      const scrolled = await hostScroll(page);
      const box = await hostBox(page);
      assert.ok(
        row.bottom - (scrolled - before) < box.top,
        JSON.stringify({ row, box, before, scrolled }),
      );
      await setKeyboard(page, await page.evaluate(() => innerHeight));
      assert.equal(await hostScroll(page), scrolled);
      await page.close();
    });

    test('in page mode focus from the ref shows the caret', async () => {
      const { page } = await open();
      await scrollingHost(page);
      await editor(page, 'd', lines(60), { scrollEnabled: false, avoidKeyboard: true });
      const box = await hostBox(page);
      await page.evaluate(async (bottom) => {
        const v = window.views.d;
        const top = (line) =>
          document.querySelector(`#d [data-line="${line}"]`).getBoundingClientRect().top;
        // The first line drawn below the scroller, inside the window.
        let line = 0;
        while (top(line) < bottom + 10) line++;
        v.apply(() => v.core.setSelection(v.core.lineStart(line), v.core.lineStart(line)));
        await window.codepad.frames(2);
        v.focus();
        await window.codepad.frames(3);
      }, box.bottom);
      const row = await caretRow(page, 'd');
      assert.ok(
        row.bottom <= box.bottom + 0.5 && row.top >= box.top - 0.5,
        JSON.stringify({ row, box }),
      );
      await page.close();
    });

    test('in page mode a narrower editor that rewraps its text shows the caret', async () => {
      const { page } = await open();
      await scrollingHost(page);
      const text = Array.from(
        { length: 60 },
        (_, i) => `line ${i} ${'abcdefghij '.repeat(4)}`,
      ).join('\n');
      await editor(page, 'd', text, { scrollEnabled: false, avoidKeyboard: true, softWrap: true });
      await tap(page, 'd', await pointAt(page, 'd', 12, 2));
      await setKeyboard(page, 300);
      const before = await hostScroll(page);
      // Every line above the caret takes two rows, and the scroller keeps its size.
      await page.evaluate(async () => {
        document.getElementById('d').style.width = '300px';
        await window.codepad.frames(3);
      });
      const row = await caretRow(page, 'd');
      assert.ok(
        (await hostScroll(page)) > before && row.bottom <= 300.5,
        JSON.stringify({ row, before }),
      );
      await page.close();
    });

    // A page-mode editor clicked on line 2, then its scroller scrolled 400 px by hand. Returns the scroll it left.
    async function scrolledAwayFromTheCaret(page, options = {}) {
      await scrollingHost(page);
      await editor(page, 'd', lines(60), { scrollEnabled: false, avoidKeyboard: true, ...options });
      await clickAt(page, 'd', 2, 1);
      await settle(page);
      return page.evaluate(async () => {
        const sv = document.getElementById('sv');
        sv.scrollTop += 400;
        await window.codepad.frames(2);
        return sv.scrollTop;
      });
    }

    test('in page mode a window switch keeps a page scrolled by hand', async () => {
      const { page } = await open();
      const scrolled = await scrolledAwayFromTheCaret(page);
      assert.ok(
        await page.evaluate(() => document.activeElement === document.querySelector('#d textarea')),
      );
      // Leaving the window blurs the textarea and coming back focuses it, while it stays the active element.
      await page.evaluate(async () => {
        const ta = document.querySelector('#d textarea');
        ta.dispatchEvent(new FocusEvent('blur'));
        ta.dispatchEvent(new FocusEvent('focus'));
        await window.codepad.frames(3);
      });
      assert.equal(await hostScroll(page), scrolled);
      await page.close();
    });

    test('in page mode a narrower editor without soft wrap keeps a page scrolled by hand', async () => {
      const { page } = await open();
      const scrolled = await scrolledAwayFromTheCaret(page);
      await page.evaluate(async () => {
        document.getElementById('d').style.width = '300px';
        await window.codepad.frames(3);
      });
      assert.equal(await hostScroll(page), scrolled);
      await page.close();
    });

    test('in page mode an outer scroller moved by hand stays when the keyboard closes', async () => {
      const { page } = await open();
      // The scroller sits 600 px down an outer one, which starts scrolled to show it at the window's top.
      await page.evaluate(() => {
        const outer = document.createElement('div');
        outer.id = 'outer';
        outer.style.cssText =
          'position:fixed;left:0;top:0;width:640px;height:100%;overflow-y:auto;';
        outer.innerHTML =
          '<div style="height:600px"></div>' +
          '<div id="sv" style="width:600px;height:400px;overflow-y:auto;border:6px solid gray;">' +
          '<div style="height:100px"></div><div id="d"></div><div style="height:100px"></div></div>' +
          '<div style="height:1200px"></div>';
        document.body.append(outer);
        outer.scrollTop = 600;
      });
      await pageKeyboard(page);
      const moved = await page.evaluate(async () => {
        const outer = document.getElementById('outer');
        const sv = document.getElementById('sv');
        // The outer scroller moved by hand takes the caret's row under the window's bottom.
        outer.scrollTop -= 500;
        await window.codepad.frames(2);
        return { outer: outer.scrollTop, sv: sv.scrollTop };
      });
      await setKeyboard(page, await page.evaluate(() => innerHeight));
      const after = await page.evaluate(() => ({
        outer: document.getElementById('outer').scrollTop,
        sv: document.getElementById('sv').scrollTop,
      }));
      assert.ok(moved.sv > 0, JSON.stringify(moved));
      assert.deepEqual(after, moved);
      await page.close();
    });

    test('in page mode the scroller shrinking while the keyboard is up shows the caret again', async () => {
      const { page } = await open();
      await scrollingHost(page);
      await pageKeyboard(page);
      await page.evaluate(async () => {
        document.getElementById('sv').style.height = '200px';
        await window.codepad.frames(3);
      });
      const box = await hostBox(page);
      const row = await caretRow(page, 'd');
      assert.ok(row.bottom <= box.bottom + 0.5, JSON.stringify({ row, box }));
      await page.close();
    });

    test('in page mode with no keyboard a scroller that runs past the window keeps the caret row in the window', async () => {
      const { page } = await open();
      await scrollingHost(page);
      await page.evaluate(() => {
        document.getElementById('sv').style.height = `${innerHeight}px`;
      });
      await editor(page, 'd', lines(60), { scrollEnabled: false, avoidKeyboard: true });
      await clickAt(page, 'd', 2, 1);
      const row = await page.evaluate(async () => {
        const v = window.views.d;
        const top = (line) =>
          document.querySelector(`#d [data-line="${line}"]`).getBoundingClientRect().top;
        const h = v.layout.rowHeight;
        // The first line whose row ends below the window but still inside the scroller.
        let line = 0;
        while (top(line) + h <= innerHeight + 5) line++;
        v.apply(() => v.core.setSelection(v.core.lineStart(line), v.core.lineStart(line)));
        v.revealSelection();
        await window.codepad.frames(3);
        return { bottom: top(line) + h, window: innerHeight };
      });
      assert.ok(row.bottom <= row.window + 0.5, JSON.stringify(row));
      await page.close();
    });

    test('in page mode Enter on the row above the keyboard scrolls the page by one row', async () => {
      const { page } = await open();
      await scrollingHost(page);
      await pageKeyboard(page);
      const before = await hostScroll(page);
      await page.keyboard.press('End');
      await page.keyboard.press('Enter');
      await settle(page);
      const row = await caretRow(page, 'd');
      const moved = (await hostScroll(page)) - before;
      assert.ok(
        before > 0 && Math.abs(moved - row.rowHeight) <= 1,
        JSON.stringify({ before, moved }),
      );
      await page.close();
    });

    test('in page mode with no range left the page does not move', async () => {
      const { page, errors } = await open();
      await scrollingHost(page);
      await page.evaluate(() => {
        const sv = document.getElementById('sv');
        sv.lastElementChild.remove();
      });
      await editor(page, 'd', lines(60), { scrollEnabled: false, avoidKeyboard: true });
      const end = await page.evaluate(() => {
        const sv = document.getElementById('sv');
        sv.scrollTop = sv.scrollHeight;
        return sv.scrollTop;
      });
      await settle(page);
      await tap(page, 'd', await pointAt(page, 'd', 58, 2));
      await setKeyboard(page, 300);
      const row = await caretRow(page, 'd');
      assert.ok(row.bottom > 300, JSON.stringify(row));
      assert.equal(await hostScroll(page), end);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('in page mode a short reveal tries again when a gap gives the scroller room', async () => {
      const { page } = await open();
      await scrollingHost(page);
      await page.evaluate(() => document.getElementById('sv').lastElementChild.remove());
      await editor(page, 'd', lines(60), { scrollEnabled: false, avoidKeyboard: true });
      await page.evaluate(() => {
        const sv = document.getElementById('sv');
        sv.scrollTop = sv.scrollHeight;
      });
      await settle(page);
      await tap(page, 'd', await pointAt(page, 'd', 58, 2));
      await setKeyboard(page, 300);
      // The editor ends the scroller at its end, so the reveal comes up short.
      const covered = await caretRow(page, 'd');
      assert.ok(covered.bottom > 300, JSON.stringify(covered));
      await page.evaluate(async () => {
        window.views.d.setDecorations([{ kind: 'gap', line: 58, rows: 10 }], -1);
        await window.codepad.frames(3);
      });
      const row = await caretRow(page, 'd');
      assert.ok(row.bottom <= 300.5, JSON.stringify(row));
      await page.close();
    });

    // A short reveal at the end of a smoothly scrolling page, then a gap too short to clear the keyboard, then one
    // that clears it: the caret's row bottom after the second gap.
    async function smoothShortReveal(page, scroller) {
      await editor(page, 'd', lines(60), { scrollEnabled: false, avoidKeyboard: true });
      await page.evaluate((scroller) => {
        const el = scroller ? document.getElementById(scroller) : document.scrollingElement;
        el.scrollTop = el.scrollHeight;
      }, scroller);
      await settle(page);
      await page.evaluate((scroller) => {
        (scroller
          ? document.getElementById(scroller)
          : document.documentElement
        ).style.scrollBehavior = 'smooth';
      }, scroller);
      await tap(page, 'd', await pointAt(page, 'd', 58, 2));
      await setKeyboard(page, 300);
      const covered = await caretRow(page, 'd');
      assert.ok(covered.bottom > 300 + 3 * covered.rowHeight, JSON.stringify(covered));
      const steps = [covered.bottom];
      for (const rows of [2, 30]) {
        await page.evaluate(async (rows) => {
          window.views.d.setDecorations([{ kind: 'gap', line: 58, rows }], -1);
          await window.codepad.frames(3);
        }, rows);
        await page.waitForTimeout(800);
        steps.push((await caretRow(page, 'd')).bottom);
      }
      steps.push(
        await page.evaluate(() => [scrollY, document.scrollingElement.scrollHeight, innerHeight]),
      );
      return steps;
    }

    test('in page mode a short reveal in a smoothly scrolling scroller tries again when it gets room', async () => {
      const { page } = await open();
      await scrollingHost(page);
      await page.evaluate(() => document.getElementById('sv').lastElementChild.remove());
      const steps = await smoothShortReveal(page, 'sv');
      assert.ok(steps[2] <= 300.5, JSON.stringify(steps));
      await page.close();
    });

    test('in page mode a short reveal works in an engine without the instant scroll behavior', async () => {
      const { page, errors } = await open();
      // An older engine rejects 'instant' as a scroll behavior, as WebIDL does for any value it doesn't know.
      await page.evaluate(() => {
        const reject = (scroll) =>
          function (options, ...rest) {
            if (options && options.behavior === 'instant')
              throw new TypeError('unknown scroll behavior');
            return scroll.call(this, options, ...rest);
          };
        Element.prototype.scrollTo = reject(Element.prototype.scrollTo);
        Element.prototype.scrollBy = reject(Element.prototype.scrollBy);
        window.scrollTo = reject(window.scrollTo);
        window.scrollBy = reject(window.scrollBy);
      });
      await scrollingHost(page);
      await page.evaluate(() => document.getElementById('sv').lastElementChild.remove());
      const steps = await smoothShortReveal(page, 'sv');
      assert.ok(steps[2] <= 300.5, JSON.stringify(steps));
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('in page mode a short reveal in a smoothly scrolling window tries again when it gets room', async () => {
      const { page } = await open();
      await page.evaluate(() => {
        const d = document.createElement('div');
        d.id = 'd';
        d.style.width = '600px';
        document.body.append(d);
      });
      const steps = await smoothShortReveal(page, null);
      assert.ok(steps[2] <= 300.5, JSON.stringify(steps));
      await page.close();
    });

    // The scroller sticks to the top of an outer one that starts with it 100 px down the window.
    const stickyHost = (page) =>
      page.evaluate(() => {
        const outer = document.createElement('div');
        outer.id = 'outer';
        outer.style.cssText =
          'position:fixed;left:0;top:0;width:640px;height:100%;overflow-y:auto;';
        outer.innerHTML =
          '<div style="height:600px"></div>' +
          '<div id="sv" style="position:sticky;top:0;width:600px;height:400px;overflow-y:auto;border:6px solid gray;">' +
          '<div style="height:100px"></div><div id="d"></div><div style="height:100px"></div></div>' +
          '<div style="height:1200px"></div>';
        document.body.append(outer);
        outer.scrollTop = 500;
      });
    const scrolls = (page) =>
      page.evaluate(() => ({
        outer: document.getElementById('outer').scrollTop,
        sv: document.getElementById('sv').scrollTop,
      }));

    test('in page mode a sticky scroller moved by hand stays when the keyboard gets shorter', async () => {
      const { page } = await open();
      await stickyHost(page);
      await pageKeyboard(page);
      // The caret's row scrolled above the scroller by hand.
      await page.evaluate(async () => {
        document.getElementById('sv').scrollTop += 300;
        await window.codepad.frames(2);
      });
      const { sv } = await scrolls(page);
      // An outer scroll past the point where the scroller sticks.
      await page.evaluate(async () => {
        document.getElementById('outer').scrollTop += 300;
        await window.codepad.frames(2);
      });
      const moved = await scrolls(page);
      assert.equal(moved.sv, sv);
      await setKeyboard(page, 320);
      assert.deepEqual(await scrolls(page), moved);
      await page.close();
    });

    test('in page mode a scroller pushed down while it scrolls by hand stays', async () => {
      const { page } = await open();
      await scrollingHost(page);
      await pageKeyboard(page);
      const before = await hostScroll(page);
      await page.evaluate(async () => {
        const sv = document.getElementById('sv');
        // A header above that grows as the page scrolls pushes the scroller down without resizing it.
        sv.addEventListener(
          'scroll',
          () => {
            sv.style.top = '100px';
          },
          { once: true },
        );
        sv.scrollTop += 10;
        await window.codepad.frames(3);
      });
      assert.equal(await hostScroll(page), before + 10);
      await page.close();
    });

    test('in page mode the scroller shrinking after an outer scroll shows the caret again', async () => {
      const { page } = await open();
      await stickyHost(page);
      await page.evaluate(() => {
        document.getElementById('sv').style.position = 'static';
        document.getElementById('outer').scrollTop = 600;
      });
      await pageKeyboard(page);
      await page.evaluate(async () => {
        document.getElementById('outer').scrollTop -= 40;
        await window.codepad.frames(2);
        document.getElementById('sv').style.height = '150px';
        await window.codepad.frames(3);
      });
      const box = await hostBox(page);
      const row = await caretRow(page, 'd');
      assert.ok(row.bottom <= box.bottom + 0.5, JSON.stringify({ row, box }));
      await page.close();
    });

    test('in page mode turning avoidKeyboard off and on drops a short reveal', async () => {
      const { page } = await open();
      await scrollingHost(page);
      await page.evaluate(() => document.getElementById('sv').lastElementChild.remove());
      await editor(page, 'd', lines(60), { scrollEnabled: false, avoidKeyboard: true });
      await page.evaluate(() => {
        const sv = document.getElementById('sv');
        sv.scrollTop = sv.scrollHeight;
      });
      await settle(page);
      await tap(page, 'd', await pointAt(page, 'd', 58, 2));
      await setKeyboard(page, 300);
      const before = await hostScroll(page);
      await page.evaluate(async () => {
        const v = window.views.d;
        v.setOptions({ avoidKeyboard: false });
        await window.codepad.frames(2);
        // Content grows below the editor while avoidance is off, which leaves the scroller where it is.
        v.setDecorations([{ kind: 'gap', line: 58, rows: 10 }], -1);
        await window.codepad.frames(2);
        v.setOptions({ avoidKeyboard: true });
        await window.codepad.frames(3);
      });
      assert.equal(await hostScroll(page), before);
      await page.close();
    });

    test('keyboardOffset keeps the caret row that far above the keyboard', async () => {
      const { page } = await open();
      await scrollingHost(page);
      await pageKeyboard(page, { keyboardOffset: 52 });
      const row = await caretRow(page, 'd');
      assert.ok(row.bottom <= 248.5 && row.bottom > 248 - row.rowHeight, JSON.stringify(row));
      await page.close();
    });

    test('a page scroll by the user is never undone', async () => {
      const { page } = await open();
      await scrollingHost(page);
      await pageKeyboard(page);
      const after = await page.evaluate(async () => {
        const sv = document.getElementById('sv');
        sv.scrollTop -= 100;
        sv.dispatchEvent(new Event('scroll'));
        const at = sv.scrollTop;
        await window.codepad.frames(3);
        return { at, now: sv.scrollTop };
      });
      assert.ok(after.at > 0 && after.now === after.at, JSON.stringify(after));
      await page.close();
    });

    test('a horizontal scroller between the editor and the page is skipped', async () => {
      const { page } = await open();
      await scrollingHost(page);
      await page.evaluate(() => {
        const d = document.getElementById('d');
        const wrap = document.createElement('div');
        wrap.style.overflowX = 'auto';
        d.replaceWith(wrap);
        wrap.append(d);
      });
      await pageKeyboard(page);
      const row = await caretRow(page, 'd');
      assert.ok((await hostScroll(page)) > 0 && row.bottom <= 300.5, JSON.stringify(row));
      await page.close();
    });

    test('the page follows when the keyboard grows', async () => {
      const { page } = await open();
      await scrollingHost(page);
      await pageKeyboard(page);
      await setKeyboard(page, 250);
      const row = await caretRow(page, 'd');
      assert.ok(row.bottom <= 250.5 && row.bottom > 250 - row.rowHeight, JSON.stringify(row));
      await page.close();
    });

    test('turning scrolling on with the keyboard up moves the keyboard into the inset', async () => {
      const { page } = await open();
      await scrollingHost(page);
      await page.evaluate(() => {
        document.getElementById('d').style.height = '1200px';
      });
      await pageKeyboard(page);
      const before = await hostScroll(page);
      await page.evaluate(async () => {
        window.views.d.setOptions({ scrollEnabled: true });
        await window.codepad.frames(3);
      });
      const row = await caretRow(page, 'd');
      assert.ok(before > 0 && (await hostScroll(page)) === before, `host at ${before}`);
      assert.ok(row.bottom <= 300.5, JSON.stringify(row));
      await page.close();
    });

    test('in page mode the textarea stays above the keyboard', async () => {
      const { page } = await open();
      await scrollingHost(page);
      await page.evaluate(() => document.getElementById('sv').lastElementChild.remove());
      await editor(page, 'd', lines(60), { scrollEnabled: false, avoidKeyboard: true });
      await page.evaluate(() => {
        const sv = document.getElementById('sv');
        sv.scrollTop = sv.scrollHeight;
      });
      await settle(page);
      await tap(page, 'd', await pointAt(page, 'd', 58, 2));
      await setKeyboard(page, 300);
      const bottom = await page.evaluate(
        () => document.querySelector('#d textarea').getBoundingClientRect().bottom,
      );
      assert.ok(bottom <= 300, `textarea bottom at ${bottom}`);
      await page.close();
    });

    test('in page mode under avoidKeyboard the arrow keys keep the caret inside the scroller with no keyboard', async () => {
      const { page } = await open();
      await scrollingHost(page);
      await editor(page, 'd', lines(60), { scrollEnabled: false, avoidKeyboard: true });
      await clickAt(page, 'd', 12, 2);
      for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowDown');
      await settle(page);
      const box = await hostBox(page);
      const low = await caretRow(page, 'd');
      for (let i = 0; i < 32; i++) await page.keyboard.press('ArrowUp');
      await settle(page);
      const high = await caretRow(page, 'd');
      assert.ok(Math.abs(low.bottom - box.bottom) <= 0.5, JSON.stringify({ low, box }));
      assert.ok(Math.abs(high.top - box.top) <= 0.5, JSON.stringify({ high, box }));
      await page.close();
    });

    test('keyboardOffset covers a scrolling editor that ends just above the keyboard', async () => {
      const { page } = await open();
      await page.evaluate(() => {
        Object.assign(document.getElementById('a').style, {
          position: 'absolute',
          top: '0px',
          height: '280px',
        });
      });
      await editor(page, 'a', lines(60), { avoidKeyboard: true, keyboardOffset: 52 });
      await tap(page, 'a', await pointAt(page, 'a', 3, 2));
      await setKeyboard(page, 300);
      // The raised line sits at 248, so 32 px of the 280 px editor count as covered.
      assert.equal(await page.evaluate(() => window.views.a.layout.insetBottom), 32);
      await page.close();
    });

    test('a readOnly editor focused by a touch takes no keyboardOffset, since no keyboard opens', async () => {
      const { page } = await open();
      await page.evaluate(() => {
        Object.assign(document.getElementById('a').style, {
          position: 'absolute',
          top: `${innerHeight - 280}px`,
          height: '280px',
        });
      });
      await editor(page, 'a', lines(60), {
        avoidKeyboard: true,
        keyboardOffset: 52,
        readOnly: true,
      });
      await tap(page, 'a', await pointAt(page, 'a', 3, 2));
      await settle(page);
      assert.equal(await page.evaluate(() => window.views.a.layout.insetBottom), 0);
      await page.close();
    });

    test('a touch tap still places the caret and focuses', async () => {
      const { page } = await open();
      await editor(page, 'a', 'abcdef\nghijkl');
      const at = await pointAt(page, 'a', 1, 3);
      const result = await page.evaluate(async ({ x, y }) => {
        const target = document.elementFromPoint(x, y);
        const init = {
          bubbles: true,
          cancelable: true,
          pointerId: 7,
          pointerType: 'touch',
          isPrimary: true,
        };
        target.dispatchEvent(new PointerEvent('pointerdown', { ...init, clientX: x, clientY: y }));
        target.dispatchEvent(new PointerEvent('pointerup', { ...init, clientX: x, clientY: y }));
        await window.codepad.frames(2);
        const v = window.views.a;
        return { head: v.core.selection.head, focused: v.focused };
      }, at);
      assert.deepEqual(result, { head: 10, focused: true });
      await page.close();
    });

    // A touch pointer event at a page point: the down on the element there, the rest on the scroller, as capture does.
    const touch = (page, id, type, p) =>
      page.evaluate(
        ([id, type, p]) => {
          const scroller = document.querySelector(`#${id} [data-scroller]`);
          const target = type === 'pointerdown' ? document.elementFromPoint(p.x, p.y) : scroller;
          target.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              cancelable: true,
              pointerId: 9,
              pointerType: 'touch',
              isPrimary: true,
              clientX: p.x,
              clientY: p.y,
            }),
          );
        },
        [id, type, p],
      );
    const settle = (page) => page.evaluate(() => window.codepad.frames(2));
    async function tap(page, id, p) {
      await touch(page, id, 'pointerdown', p);
      await touch(page, id, 'pointerup', p);
      await settle(page);
    }
    async function longPress(page, id, p) {
      await touch(page, id, 'pointerdown', p);
      await page.waitForTimeout(550);
      await touch(page, id, 'pointerup', p);
      await settle(page);
    }
    // Each shown handle's tip, the point it hangs from, in page coordinates.
    const tips = (page, id) =>
      page.evaluate((id) => {
        const out = {};
        for (const el of document.querySelectorAll(`#${id} [data-handle]`)) {
          if (getComputedStyle(el).display === 'none') continue;
          const r = el.querySelector('svg').getBoundingClientRect();
          const kind = el.dataset.handle;
          const x = kind === 'start' ? r.right : kind === 'end' ? r.left : (r.left + r.right) / 2;
          out[kind] = { x, y: r.top };
        }
        return out;
      }, id);
    // Marks the page's clock for fadeSince.
    const markNow = (page) =>
      page.evaluate(() => {
        window.mark = performance.now();
      });
    // Waits frame by frame until no handle shows, and returns the ms since markNow on the page's clock.
    const fadeSince = (page, id) =>
      page.evaluate(async (id) => {
        const shown = () =>
          [...document.querySelectorAll(`#${id} [data-handle]`)].some(
            (el) => getComputedStyle(el).display !== 'none',
          );
        while (shown()) await new Promise((r) => requestAnimationFrame(r));
        return performance.now() - window.mark;
      }, id);
    // Drags a handle, held 10 px under its tip, until the text point it reads is at.
    async function dragHandle(page, id, kind, at) {
      const tip = (await tips(page, id))[kind];
      const row = await page.evaluate((id) => window.views[id].layout.rowHeight, id);
      const from = { x: tip.x, y: tip.y + 10 };
      const to = { x: at.x, y: at.y + row / 2 + 10 };
      await touch(page, id, 'pointerdown', from);
      for (let i = 1; i <= 4; i++)
        await touch(page, id, 'pointermove', {
          x: from.x + ((to.x - from.x) * i) / 4,
          y: from.y + ((to.y - from.y) * i) / 4,
        });
      await touch(page, id, 'pointerup', to);
      await settle(page);
    }

    test('a handle drag the browser blurs mid-hold ends with the editor focused', async () => {
      const { page } = await open();
      await editor(page, 'a', 'alpha beta gamma');
      await longPress(page, 'a', await pointAt(page, 'a', 0, 7));
      const tip = (await tips(page, 'a')).end;
      const from = { x: tip.x, y: tip.y + 10 };
      await touch(page, 'a', 'pointerdown', from);
      // Chrome on Android blurs the textarea about 500 ms into a held touch.
      await page.evaluate(() => document.querySelector('#a textarea').blur());
      await touch(page, 'a', 'pointermove', { x: from.x + 20, y: from.y });
      await touch(page, 'a', 'pointerup', { x: from.x + 20, y: from.y });
      await settle(page);
      assert.equal(await page.evaluate(() => window.views.a.focused), true);
      assert.deepEqual(Object.keys(await tips(page, 'a')).sort(), ['end', 'start']);
      await page.close();
    });

    test('a tap shows the insertion handle and it hides after 4 s', async () => {
      const { page, errors } = await open();
      await editor(page, 'a', 'abcdef\nghijkl');
      const at = await pointAt(page, 'a', 1, 3);
      await tap(page, 'a', at);
      await markNow(page);
      const shown = await tips(page, 'a');
      assert.deepEqual(Object.keys(shown), ['insertion']);
      const caret = await page.evaluate(() => {
        const v = window.views.a;
        const box = document.getElementById('a').firstElementChild.getBoundingClientRect();
        const r = v.caretRect(v.core.selection.head);
        return { x: r.x + box.left, y: r.y + r.height + box.top };
      });
      assert.ok(Math.abs(shown.insertion.x - caret.x) <= 1, JSON.stringify({ shown, caret }));
      assert.ok(Math.abs(shown.insertion.y - caret.y) <= 1, JSON.stringify({ shown, caret }));
      const fade = await fadeSince(page, 'a');
      assert.ok(fade > 3800 && fade < 5000, `hid ${fade} ms after the tap`);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('a long press selects the word and shows both handles', async () => {
      const { page, errors } = await open();
      await editor(page, 'a', 'alpha beta gamma');
      await longPress(page, 'a', await pointAt(page, 'a', 0, 7));
      assert.deepEqual(await selectionOf(page, 'a'), [6, 10]);
      const shown = await tips(page, 'a');
      assert.deepEqual(Object.keys(shown).sort(), ['end', 'start']);
      const word = await page.evaluate(() => {
        const v = window.views.a;
        const box = document.getElementById('a').firstElementChild.getBoundingClientRect();
        return { start: v.caretRect(6).x + box.left, end: v.caretRect(10).x + box.left };
      });
      assert.ok(Math.abs(shown.start.x - word.start) <= 1, JSON.stringify({ shown, word }));
      assert.ok(Math.abs(shown.end.x - word.end) <= 1, JSON.stringify({ shown, word }));
      assert.equal(await page.evaluate(() => window.views.a.focused), true);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('dragging the end handle past the start handle swaps the ends', async () => {
      const { page } = await open();
      await editor(page, 'a', 'alpha beta gamma');
      await longPress(page, 'a', await pointAt(page, 'a', 0, 7));
      await dragHandle(page, 'a', 'end', await pointAt(page, 'a', 0, 2));
      assert.deepEqual(await selectionOf(page, 'a'), [6, 2]);
      const shown = await tips(page, 'a');
      const ends = await page.evaluate(() => {
        const v = window.views.a;
        const box = document.getElementById('a').firstElementChild.getBoundingClientRect();
        return { start: v.caretRect(2).x + box.left, end: v.caretRect(6).x + box.left };
      });
      assert.ok(Math.abs(shown.start.x - ends.start) <= 1, JSON.stringify({ shown, ends }));
      assert.ok(Math.abs(shown.end.x - ends.end) <= 1, JSON.stringify({ shown, ends }));
      await page.close();
    });

    test('a mouse down hides the handles a touch showed', async () => {
      const { page } = await open();
      await editor(page, 'a', 'alpha beta gamma\nsecond');
      await longPress(page, 'a', await pointAt(page, 'a', 0, 7));
      assert.equal(Object.keys(await tips(page, 'a')).length, 2);
      await clickAt(page, 'a', 1, 2);
      await settle(page);
      assert.deepEqual(await tips(page, 'a'), {});
      await page.close();
    });

    test('a desktop drag shows no handles', async () => {
      const { page } = await open();
      await editor(page, 'a', 'abcdef\nghijkl');
      await dragThrough(page, await pointAt(page, 'a', 0, 1), [await pointAt(page, 'a', 1, 3)]);
      await settle(page);
      assert.deepEqual(await selectionOf(page, 'a'), [1, 10]);
      assert.deepEqual(await tips(page, 'a'), {});
      await page.close();
    });

    test('the handle of an end scrolled out of view hides', async () => {
      const { page } = await open();
      await editor(page, 'a', lines(300));
      await longPress(page, 'a', await pointAt(page, 'a', 1, 1));
      await page.evaluate(async () => {
        const v = window.views.a;
        v.apply(() => v.core.setSelection(v.core.lineStart(1), v.core.lineStart(12) + 2));
        document.querySelector('#a [data-scroller]').scrollTop = v.layout.rowHeight * 4;
        await window.codepad.frames(3);
      });
      assert.deepEqual(Object.keys(await tips(page, 'a')), ['end']);
      await page.close();
    });

    test('the handles of a selection over an Arabic word stand at its logical ends', async () => {
      const { page } = await open();
      await editor(page, 'a', 'abc مرحبا xyz');
      const word = await page.evaluate(() => {
        const el = document.querySelector('#a [data-line="0"]');
        const node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
        const range = document.createRange();
        range.setStart(node, 4);
        range.setEnd(node, 9);
        const r = range.getBoundingClientRect();
        return { left: r.left, right: r.right, y: r.top + r.height / 2 };
      });
      await tap(page, 'a', await pointAt(page, 'a', 0, 1));
      await page.evaluate(async () => {
        const v = window.views.a;
        v.apply(() => v.core.setSelection(4, 9));
        await window.codepad.frames(2);
      });
      const shown = await tips(page, 'a');
      assert.ok(Math.abs(shown.start.x - word.left) <= 1, JSON.stringify({ shown, word }));
      assert.ok(Math.abs(shown.end.x - word.right) <= 1, JSON.stringify({ shown, word }));
      await page.close();
    });

    test('dragging the end handle onto a letter of an Arabic word ends the selection at that letter', async () => {
      const { page } = await open();
      await editor(page, 'a', 'abc مرحبا xyz');
      await longPress(page, 'a', await pointAt(page, 'a', 0, 1));
      assert.deepEqual(await selectionOf(page, 'a'), [0, 3]);
      const letter = await page.evaluate(() => {
        const el = document.querySelector('#a [data-line="0"]');
        const node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
        const range = document.createRange();
        range.setStart(node, 6);
        range.setEnd(node, 7);
        const r = range.getBoundingClientRect();
        return { x: r.right - r.width / 4, y: r.top + r.height / 2 };
      });
      await dragHandle(page, 'a', 'end', letter);
      assert.deepEqual(await selectionOf(page, 'a'), [0, 6]);
      await page.close();
    });

    test('under readOnly a long press selects and a handle drag leaves the text alone', async () => {
      const { page } = await open();
      await editor(page, 'a', 'alpha beta gamma', { readOnly: true });
      await longPress(page, 'a', await pointAt(page, 'a', 0, 7));
      assert.deepEqual(await selectionOf(page, 'a'), [6, 10]);
      await dragHandle(page, 'a', 'end', await pointAt(page, 'a', 0, 13));
      assert.deepEqual(await selectionOf(page, 'a'), [6, 13]);
      assert.equal(await textOf(page, 'a'), 'alpha beta gamma');
      await page.close();
    });

    // The edit menu that shows: its labels in order, its page box, and how many menus show.
    const menuOf = (page) =>
      page.evaluate(() => {
        const shown = [...document.querySelectorAll('[data-codepad-menu]')].filter(
          (el) => getComputedStyle(el).display !== 'none',
        );
        if (shown.length === 0) return null;
        const r = shown[0].getBoundingClientRect();
        return {
          labels: [...shown[0].querySelectorAll('button')].map((b) => b.textContent),
          box: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
          count: shown.length,
        };
      });
    async function pressMenu(page, label) {
      const p = await page.evaluate((label) => {
        const button = [...document.querySelectorAll('[data-codepad-menu] button')].find(
          (b) => b.textContent === label && getComputedStyle(b.parentElement).display !== 'none',
        );
        const r = button.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }, label);
      await page.mouse.click(p.x, p.y);
      await settle(page);
    }
    // The left of a menu centred on x and kept inside editor a's box.
    const centredLeft = (page, menu, x) =>
      page.evaluate(
        ([width, x]) => {
          const r = document.getElementById('a').getBoundingClientRect();
          return Math.max(r.left, Math.min(x - width / 2, r.right - width));
        },
        [menu.box.right - menu.box.left, x],
      );
    // Records the text every copy or cut event carries, after the editor wrote it.
    const recordClipboard = (page) =>
      page.evaluate(() => {
        window.copied = [];
        for (const type of ['copy', 'cut'])
          document.addEventListener(type, (e) =>
            window.copied.push(e.clipboardData.getData('text/plain')),
          );
      });

    test('a long press shows Cut, Copy, Paste and Select all in that order', async () => {
      const { page, errors } = await open();
      await editor(page, 'a', 'alpha beta gamma');
      await longPress(page, 'a', await pointAt(page, 'a', 0, 7));
      assert.deepEqual((await menuOf(page))?.labels, ['Cut', 'Copy', 'Paste', 'Select all']);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('a tap on the insertion handle shows the menu', async () => {
      const { page } = await open();
      await editor(page, 'a', 'alpha beta gamma');
      await tap(page, 'a', await pointAt(page, 'a', 0, 3));
      assert.equal(await menuOf(page), null);
      const tip = (await tips(page, 'a')).insertion;
      await tap(page, 'a', { x: tip.x, y: tip.y + 10 });
      assert.deepEqual((await menuOf(page))?.labels, ['Paste', 'Select all']);
      assert.deepEqual(await selectionOf(page, 'a'), [3, 3]);
      await page.close();
    });

    test('the insertion handle fades 4 s after a touch on it, with its menu open and in place', async () => {
      const { page } = await open();
      await editor(page, 'a', 'alpha beta gamma');
      await tap(page, 'a', await pointAt(page, 'a', 0, 3));
      await page.waitForTimeout(3000);
      const tip = (await tips(page, 'a')).insertion;
      // A finger held still on the handle past its 4 s keeps it, and the release starts the 4 s again.
      await touch(page, 'a', 'pointerdown', { x: tip.x, y: tip.y + 10 });
      await page.waitForTimeout(1500);
      await touch(page, 'a', 'pointerup', { x: tip.x, y: tip.y + 10 });
      await markNow(page);
      await settle(page);
      assert.deepEqual(Object.keys(await tips(page, 'a')), ['insertion']);
      const before = (await menuOf(page))?.box;
      assert.ok(before);
      const fade = await fadeSince(page, 'a');
      assert.ok(fade > 3800 && fade < 5000, `hid ${fade} ms after the release`);
      assert.deepEqual((await menuOf(page))?.box, before);
      await page.close();
    });

    test('the insertion handle moved and then held still stays past its 4 s', async () => {
      const { page } = await open();
      await editor(page, 'a', 'alpha beta gamma');
      await tap(page, 'a', await pointAt(page, 'a', 0, 3));
      const tip = (await tips(page, 'a')).insertion;
      const to = await pointAt(page, 'a', 0, 8);
      await touch(page, 'a', 'pointerdown', { x: tip.x, y: tip.y + 10 });
      await touch(page, 'a', 'pointermove', { x: to.x, y: tip.y + 10 });
      // On the page's own timers, so a 4 s fade started by the move fires first.
      await page.evaluate(() => new Promise((r) => setTimeout(r, 4300)));
      await settle(page);
      assert.deepEqual(Object.keys(await tips(page, 'a')), ['insertion']);
      await touch(page, 'a', 'pointerup', { x: to.x, y: tip.y + 10 });
      await page.close();
    });

    test('an arrow key after a long-pressed word shows no insertion handle from an earlier tap', async () => {
      const { page } = await open();
      await editor(page, 'a', 'alpha beta gamma');
      await tap(page, 'a', await pointAt(page, 'a', 0, 3));
      await longPress(page, 'a', await pointAt(page, 'a', 0, 7));
      await page.keyboard.press('ArrowRight');
      await settle(page);
      assert.deepEqual(await page.evaluate(() => window.views.a.core.selection), {
        anchor: 10,
        head: 10,
      });
      assert.deepEqual(await tips(page, 'a'), {});
      await page.close();
    });

    test('a refused Paste from the handle menu warns once and changes nothing', async () => {
      const { page, warnings } = await open();
      await editor(page, 'a', 'alpha beta gamma');
      await page.evaluate(() =>
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: { readText: () => Promise.reject(new Error('NotAllowedError')) },
        }),
      );
      await tap(page, 'a', await pointAt(page, 'a', 0, 3));
      const tip = (await tips(page, 'a')).insertion;
      await tap(page, 'a', { x: tip.x, y: tip.y + 10 });
      await pressMenu(page, 'Paste');
      await settle(page);
      assert.equal(await menuOf(page), null);
      assert.equal(await page.evaluate(() => window.views.a.core.text()), 'alpha beta gamma');
      assert.equal(warnings.length, 1);
      await page.close();
    });

    test('readOnly shows only Copy and Select all and the textarea stays readonly', async () => {
      const { page } = await open();
      await editor(page, 'a', 'alpha beta gamma', { readOnly: true });
      await longPress(page, 'a', await pointAt(page, 'a', 0, 7));
      assert.deepEqual((await menuOf(page))?.labels, ['Copy', 'Select all']);
      assert.equal(await page.evaluate(() => document.querySelector('#a textarea').readOnly), true);
      await page.close();
    });

    test("the menu's Copy puts all 3000 selected lines on the clipboard", async () => {
      const { page } = await open();
      if (engine === chromium)
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      const text = lines(3000);
      await editor(page, 'a', text);
      await recordClipboard(page);
      await longPress(page, 'a', await pointAt(page, 'a', 1, 1));
      await pressMenu(page, 'Select all');
      await pressMenu(page, 'Copy');
      assert.deepEqual(await page.evaluate(() => window.copied), [text]);
      if (engine === chromium)
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), text);
      assert.equal(await menuOf(page), null);
      await page.close();
    });

    test("the menu's Cut removes the selection in one undo step", async () => {
      const { page } = await open();
      await editor(page, 'a', 'alpha beta gamma');
      await recordClipboard(page);
      await longPress(page, 'a', await pointAt(page, 'a', 0, 7));
      await pressMenu(page, 'Cut');
      assert.equal(await textOf(page, 'a'), 'alpha  gamma');
      assert.deepEqual(await page.evaluate(() => window.copied), ['beta']);
      assert.equal(await menuOf(page), null);
      await page.keyboard.press('ControlOrMeta+z');
      assert.equal(await textOf(page, 'a'), 'alpha beta gamma');
      await page.close();
    });

    test('Select all keeps the menu and moves it', async () => {
      const { page } = await open();
      await editor(page, 'a', lines(40));
      await longPress(page, 'a', await pointAt(page, 'a', 6, 1));
      const before = await menuOf(page);
      await pressMenu(page, 'Select all');
      const after = await menuOf(page);
      assert.deepEqual(await selectionOf(page, 'a'), [0, lines(40).length]);
      assert.ok(
        after !== null && after.box.top !== before.box.top,
        JSON.stringify({ before, after }),
      );
      await page.close();
    });

    test('the menu follows the selection on scroll and hides when it scrolls out', async () => {
      const { page } = await open();
      await editor(page, 'a', lines(300));
      await longPress(page, 'a', await pointAt(page, 'a', 8, 1));
      const before = await menuOf(page);
      const row = await page.evaluate(() => window.views.a.layout.rowHeight);
      const scroll = (rows) =>
        page.evaluate(async (y) => {
          document.querySelector('#a [data-scroller]').scrollTop = y;
          await window.codepad.frames(3);
        }, rows * row);
      await scroll(2);
      const moved = await menuOf(page);
      assert.ok(
        Math.abs(before.box.top - moved.box.top - 2 * row) <= 1,
        JSON.stringify({ before, moved }),
      );
      await scroll(20);
      assert.equal(await menuOf(page), null);
      await page.close();
    });

    test('the menu over line 0 opens below the selection', async () => {
      const { page } = await open();
      await editor(page, 'a', 'alpha beta gamma\nsecond');
      await longPress(page, 'a', await pointAt(page, 'a', 0, 7));
      const menu = await menuOf(page);
      const line = await page.evaluate(() =>
        document.querySelector('#a [data-line="0"]').getBoundingClientRect().toJSON(),
      );
      assert.ok(menu.box.top >= line.bottom, JSON.stringify({ menu, line }));
      await page.close();
    });

    test('the menu anchors to the end in view when the other end is scrolled out', async () => {
      const { page } = await open();
      await editor(page, 'a', lines(300));
      await longPress(page, 'a', await pointAt(page, 'a', 2, 1));
      const end = await page.evaluate(async () => {
        const v = window.views.a;
        const head = v.core.lineStart(12) + 3;
        v.apply(() => v.core.setSelection(v.core.lineStart(2), head));
        document.querySelector('#a [data-scroller]').scrollTop = v.layout.rowHeight * 5;
        await window.codepad.frames(3);
        const box = document.getElementById('a').firstElementChild.getBoundingClientRect();
        const r = v.caretRect(head);
        return { x: r.x + box.left, top: r.y + box.top };
      });
      const menu = await menuOf(page);
      assert.ok(Math.abs(menu.box.left - (await centredLeft(page, menu, end.x))) <= 1);
      assert.ok(Math.abs(menu.box.bottom + 8 - end.top) <= 1, JSON.stringify({ menu, end }));
      await page.close();
    });

    test('a right click shows the menu at the pointer', async () => {
      const { page } = await open();
      await editor(page, 'a', 'one\ntwo\nthree\nfour\nfive\nthis line runs on past the middle');
      const at = await pointAt(page, 'a', 5, 30);
      await page.mouse.click(at.x, at.y, { button: 'right' });
      await settle(page);
      const menu = await menuOf(page);
      assert.deepEqual(menu?.labels, ['Paste', 'Select all']);
      const width = menu.box.right - menu.box.left;
      assert.ok(Math.abs(menu.box.left - (at.x - width / 2)) <= 1, JSON.stringify({ menu, at }));
      assert.ok(Math.abs(menu.box.bottom + 8 - at.y) <= 1, JSON.stringify({ menu, at }));
      assert.deepEqual(await selectionOf(page, 'a'), [54, 54]);
      await page.close();
    });

    test("showing the menu in one editor hides the other's and its Copy copies its own text", async () => {
      const { page } = await open();
      await editor(page, 'a', 'alpha beta gamma');
      await editor(page, 'b', 'delta epsilon');
      await recordClipboard(page);
      await longPress(page, 'a', await pointAt(page, 'a', 0, 7));
      await longPress(page, 'b', await pointAt(page, 'b', 0, 8));
      assert.equal((await menuOf(page))?.count, 1);
      await pressMenu(page, 'Copy');
      assert.deepEqual(await page.evaluate(() => window.copied), ['epsilon']);
      await page.close();
    });

    test('a typed key hides the menu', async () => {
      const { page } = await open();
      await editor(page, 'a', 'alpha beta gamma');
      await longPress(page, 'a', await pointAt(page, 'a', 0, 7));
      assert.notEqual(await menuOf(page), null);
      await page.keyboard.type('x');
      await settle(page);
      assert.equal(await textOf(page, 'a'), 'alpha x gamma');
      assert.equal(await menuOf(page), null);
      await page.close();
    });

    test('Paste is missing when navigator.clipboard is', async () => {
      const { page } = await open();
      await page.evaluate(() =>
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }),
      );
      await editor(page, 'a', 'alpha beta gamma');
      await longPress(page, 'a', await pointAt(page, 'a', 0, 7));
      assert.deepEqual((await menuOf(page))?.labels, ['Cut', 'Copy', 'Select all']);
      await page.close();
    });

    test('a hidden tab finishes a first parse', async () => {
      const { page, errors } = await open();
      const parsed = await page.evaluate(async () => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
        window.requestAnimationFrame = () => 0;
        const { EditorView, loadCore } = window.codepad;
        const v = new EditorView(document.getElementById('a'), await loadCore(), 'let x = 1;\n');
        v.setLanguage('javascript');
        const end = performance.now() + 3000;
        while (performance.now() < end) {
          if (v.core.snapshot !== 0) return true;
          await new Promise((r) => setTimeout(r, 20));
        }
        return false;
      });
      assert.equal(parsed, true);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('findNext on a destroyed view resolves null', async () => {
      const { page, errors } = await open();
      await editor(page, 'a', 'one two one');
      const out = await page.evaluate(async () => {
        const v = window.views.a;
        await v.setSearch({ text: 'one' });
        v.destroy();
        const late = new Promise((r) => setTimeout(() => r('pending'), 1000));
        const settle = (p) => Promise.race([p, late]);
        return [
          await settle(v.findNext()),
          await settle(v.findPrevious()),
          await settle(v.replaceCurrent('x')),
          await settle(v.replaceAll('x')),
        ];
      });
      assert.deepEqual(out, [null, null, false, 0]);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('a historyUndo aimed at another field undoes the focused editor and leaves the field', async () => {
      const { page, errors } = await open();
      await editor(page, 'a', 'abc');
      await clickAt(page, 'a', 0, 3);
      await page.keyboard.type('x');
      const out = await page.evaluate(() => {
        const field = document.createElement('input');
        field.value = 'fed';
        document.body.append(field);
        const ta = document.querySelector('#a textarea');
        const e = new InputEvent('beforeinput', {
          inputType: 'historyUndo',
          bubbles: true,
          cancelable: true,
        });
        field.dispatchEvent(e);
        return {
          prevented: e.defaultPrevented,
          text: window.views.a.core.text(),
          field: field.value,
          focused: document.activeElement === ta,
        };
      });
      assert.deepEqual(out, { prevented: true, text: 'abc', field: 'fed', focused: true });
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('a historyUndo aimed at another editor undoes only the focused one', async () => {
      const { page, errors } = await open();
      await editor(page, 'a', 'abc');
      await editor(page, 'b', 'def');
      await clickAt(page, 'b', 0, 3);
      await page.keyboard.type('y');
      await clickAt(page, 'a', 0, 3);
      await page.keyboard.type('x');
      const out = await page.evaluate(() => {
        const e = new InputEvent('beforeinput', {
          inputType: 'historyUndo',
          bubbles: true,
          cancelable: true,
        });
        document.querySelector('#b textarea').dispatchEvent(e);
        return { a: window.views.a.core.text(), b: window.views.b.core.text() };
      });
      assert.deepEqual(out, { a: 'abc', b: 'defy' });
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('a key pressed while a mouse drag is held types at the caret it moved to', async () => {
      const { page } = await open();
      await editor(page, 'a', 'abcdef\nghijkl');
      const at = await pointAt(page, 'a', 0, 1);
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.type('X');
      await page.mouse.up();
      assert.equal(await textOf(page, 'a'), 'abcdef\nghiXjkl');
      await page.close();
    });

    test('a letter typed during a mouse drag replaces the dragged selection', async () => {
      const { page } = await open();
      await editor(page, 'a', 'abcdef\nghijkl');
      const from = await pointAt(page, 'a', 0, 1);
      const to = await pointAt(page, 'a', 1, 3);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 4 });
      await page.keyboard.type('X');
      await page.mouse.up();
      assert.equal(await textOf(page, 'a'), 'aXjkl');
      await page.close();
    });

    test('under avoidKeyboard a viewport resize after a tap keeps the insertion handle', async () => {
      const { page } = await open();
      await editor(page, 'a', 'abcdef\nghijkl', { avoidKeyboard: true });
      await tap(page, 'a', await pointAt(page, 'a', 1, 3));
      assert.deepEqual(Object.keys(await tips(page, 'a')), ['insertion']);
      await page.evaluate(() => window.visualViewport.dispatchEvent(new Event('resize')));
      await settle(page);
      assert.deepEqual(Object.keys(await tips(page, 'a')), ['insertion']);
      await page.close();
    });

    test('a page scroll after a tap keeps the insertion handle', async () => {
      const { page } = await open();
      await editor(page, 'c', lines(300), { scrollEnabled: false });
      await tap(page, 'c', await pointAt(page, 'c', 2, 3));
      assert.deepEqual(Object.keys(await tips(page, 'c')), ['insertion']);
      await page.evaluate(async () => {
        window.scrollBy(0, 40);
        await window.codepad.frames(3);
      });
      assert.deepEqual(Object.keys(await tips(page, 'c')), ['insertion']);
      await page.close();
    });

    test('Select all in the middle of a long file keeps the menu on screen', async () => {
      const { page } = await open();
      await editor(page, 'a', lines(400));
      await page.evaluate(async () => {
        window.views.a.scrollToLine(200);
        await window.codepad.frames(3);
      });
      await longPress(page, 'a', await pointAt(page, 'a', 203, 1));
      await pressMenu(page, 'Select all');
      const menu = await menuOf(page);
      const box = await page.evaluate(() =>
        document.getElementById('a').getBoundingClientRect().toJSON(),
      );
      assert.ok(menu !== null, 'the menu shows');
      assert.ok(
        menu.box.top >= box.top && menu.box.bottom <= box.bottom,
        JSON.stringify({ menu, box }),
      );
      await page.close();
    });

    test('a selection from the top row to the bottom row keeps the menu inside the viewport', async () => {
      const { page } = await open();
      await editor(page, 'a', lines(100));
      const box = await page.evaluate(() =>
        document.getElementById('a').getBoundingClientRect().toJSON(),
      );
      const shown = await page.evaluate(() => window.views.a.visibleLines());
      await longPress(page, 'a', await pointAt(page, 'a', shown.first, 1));
      await page.evaluate(
        async ([first, last]) => {
          const v = window.views.a;
          v.apply(() => v.core.setSelection(v.core.lineStart(first), v.core.lineEnd(last)));
          await window.codepad.frames(3);
        },
        [shown.first, shown.last - 1],
      );
      const menu = await menuOf(page);
      assert.ok(menu !== null, 'the menu shows');
      assert.ok(
        menu.box.top >= box.top && menu.box.bottom <= box.bottom,
        JSON.stringify({ menu, box }),
      );
      await page.close();
    });

    test('typing after replaceRange, setText and undo lands at the core caret', async () => {
      const { page } = await open();
      await editor(page, 'a', 'abc');
      await clickAt(page, 'a', 0, 3);
      for (const step of [
        (v) => v.apply(() => v.core.replace(0, 0, 'Q')),
        (v) => v.apply(() => v.core.setText('new')),
        (v) => v.apply(() => v.core.undo()),
      ]) {
        await page.evaluate(`(${step})(window.views.a)`);
        const head = await page.evaluate(() => window.views.a.core.selection.head);
        const before = await textOf(page, 'a');
        await page.keyboard.type('z');
        assert.equal(await textOf(page, 'a'), `${before.slice(0, head)}z${before.slice(head)}`);
      }
      await page.close();
    });

    const head = (page) => page.evaluate(() => window.views.a.core.selection.head);

    test('ArrowDown keeps the column across a shorter line', async () => {
      const { page, errors } = await open();
      await editor(page, 'a', 'abcdef\nab\nabcdef');
      await clickAt(page, 'a', 0, 5);
      await page.keyboard.press('ArrowDown');
      assert.equal(await head(page), 9);
      await page.keyboard.press('ArrowDown');
      assert.equal(await head(page), 15);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('ArrowDown on the last visible row scrolls and moves', async () => {
      const { page } = await open();
      await editor(page, 'a', Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n'));
      await clickAt(page, 'a', 0, 2);
      const rows = await page.evaluate(() => {
        const v = window.views.a;
        return Math.ceil(v.layout.viewportHeight / v.layout.rowHeight);
      });
      for (let i = 0; i < rows + 3; i++) await page.keyboard.press('ArrowDown');
      const result = await page.evaluate(async () => {
        const v = window.views.a;
        await window.codepad.frames(2);
        const caret = v.caretRect(v.core.selection.head);
        return { line: v.core.lineAt(v.core.selection.head), y: caret?.y ?? null };
      });
      assert.equal(result.line, rows + 3);
      assert.ok(result.y !== null && result.y >= 0 && result.y < 300, `caret y ${result.y}`);
      await page.close();
    });

    test('Enter on the last visible row keeps the caret in view', async () => {
      const { page } = await open();
      await editor(page, 'a', Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n'));
      const last = await page.evaluate(() => {
        const v = window.views.a;
        return Math.floor(v.layout.viewportHeight / v.layout.rowHeight) - 1;
      });
      await clickAt(page, 'a', last, 6);
      for (let i = 0; i < 3; i++) await page.keyboard.press('Enter');
      const y = await page.evaluate(async () => {
        const v = window.views.a;
        await window.codepad.frames(2);
        return v.caretRect(v.core.selection.head)?.y ?? null;
      });
      assert.ok(y !== null && y >= 0 && y < 300, `caret y ${y}`);
      await page.close();
    });

    test("a typed letter keeps its line's element", async () => {
      const { page } = await open();
      await editor(page, 'a', 'def a():\n    return b\n');
      await page.evaluate(async () => {
        window.views.a.setLanguage('python');
        await window.codepad.until(() => window.views.a.core.snapshot !== 0);
      });
      await clickAt(page, 'a', 1, 12);
      await page.evaluate(() => {
        window.kept = document.querySelector('#a [data-line="1"]');
      });
      await page.keyboard.type('x');
      const same = await page.evaluate(async () => {
        const v = window.views.a;
        await window.codepad.until(() => v.core.snapshot !== 0 && v.core.revision > 0);
        await window.codepad.frames(3);
        return document.querySelector('#a [data-line="1"]') === window.kept;
      });
      assert.equal(await textOf(page, 'a'), 'def a():\n    return bx\n');
      assert.equal(same, true);
      await page.close();
    });

    test('a typed letter keeps the span elements of its line when the spans keep their styles', async () => {
      const { page } = await open();
      await editor(page, 'a', 'def a():\n    return b\n');
      await page.evaluate(async () => {
        window.views.a.setLanguage('python');
        await window.codepad.until(() => window.views.a.core.snapshot !== 0);
      });
      await clickAt(page, 'a', 1, 12);
      await page.evaluate(() => {
        window.keptSpans = [...document.querySelectorAll('#a [data-line="1"] span')];
      });
      await page.keyboard.type('x');
      const kept = await page.evaluate(async () => {
        const v = window.views.a;
        await window.codepad.until(() => v.core.snapshot !== 0 && v.core.revision > 0);
        await window.codepad.frames(3);
        const now = [...document.querySelectorAll('#a [data-line="1"] span')];
        return {
          count: [window.keptSpans.length, now.length],
          same: now.every((s, i) => s === window.keptSpans[i]),
          last: now.at(-1)?.textContent,
        };
      });
      assert.equal(await textOf(page, 'a'), 'def a():\n    return bx\n');
      assert.deepEqual(kept.count, [2, 2]);
      assert.equal(kept.last, 'bx');
      assert.equal(kept.same, true);
      await page.close();
    });

    test('no text node of a 2M-character line is longer than TEXT_CHUNK', async () => {
      const { page } = await open();
      await editor(page, 'a', 'a=b(c,d);'.repeat(222223));
      const { longest, total } = await page.evaluate(() => {
        const el = document.querySelector('#a [data-line="0"]');
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let longest = 0;
        let total = 0;
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          longest = Math.max(longest, n.data.length);
          total += n.data.length;
        }
        return { longest, total };
      });
      assert.equal(total, 2000007);
      assert.ok(longest <= 4096, `longest text node ${longest}`);
      await page.close();
    });

    test('a click and a selection across a chunk edge land on the right columns', async () => {
      const { page } = await open();
      await editor(page, 'a', 'a=b(c,d);'.repeat(1200), { softWrap: true });
      const edge = await page.evaluate(async () => {
        const v = window.views.a;
        const edge = document.querySelector('#a [data-line="0"]').firstChild.data.length;
        v.apply(() => v.core.setSelection(edge, edge));
        v.revealSelection();
        await window.codepad.frames(3);
        return edge;
      });
      assert.ok(edge < 10800, `one text node holds ${edge} units`);
      await clickAt(page, 'a', 0, edge + 2);
      assert.equal(await page.evaluate(() => window.views.a.core.selection.head), edge + 2);
      await clickAt(page, 'a', 0, edge - 2);
      assert.equal(await page.evaluate(() => window.views.a.core.selection.head), edge - 2);
      const { painted, pieces, expected } = await page.evaluate(async (edge) => {
        const v = window.views.a;
        v.apply(() => v.core.setSelection(edge - 3, edge + 3));
        await window.codepad.frames(2);
        const widths = [...document.querySelectorAll('#a [data-selection] > div')].map(
          (d) => d.getBoundingClientRect().width,
        );
        const range = document.createRange();
        const first = document.querySelector('#a [data-line="0"]').firstChild;
        range.setStart(first, 0);
        range.setEnd(first, 6);
        return {
          painted: widths.reduce((a, b) => a + b, 0),
          pieces: widths.length,
          expected: range.getBoundingClientRect().width,
        };
      }, edge);
      // WebKit on Linux rounds each piece's rect out to whole pixels, so every piece may add one.
      assert.ok(
        Math.abs(painted - expected) < 1 + pieces,
        `selection ${painted} px in ${pieces} pieces, six columns ${expected} px`,
      );
      await page.close();
    });

    test('typing past the right edge keeps the caret in view without soft wrap', async () => {
      const { page } = await open();
      await editor(page, 'a', 'x');
      await clickAt(page, 'a', 0, 1);
      await page.keyboard.type('a'.repeat(90));
      const { x, width, textarea } = await page.evaluate(async () => {
        const v = window.views.a;
        await window.codepad.frames(2);
        const caret = v.caretRect(v.core.selection.head);
        return {
          x: caret?.x ?? -1,
          width: document.getElementById('a').clientWidth,
          textarea: Number.parseFloat(document.querySelector('#a textarea').style.left),
        };
      });
      assert.ok(x >= 0 && x <= width, `caret x ${x} of ${width}`);
      // The keyboard's candidate window opens at the textarea.
      assert.ok(Math.abs(textarea - x) <= 1, `textarea at ${textarea}, caret at ${x}`);
      await page.close();
    });

    // Each underline as drawn, one box per row, relative to the editor's root.
    const bars = (page, id) =>
      page.evaluate(async (id) => {
        await window.codepad.frames(2);
        const root = document.getElementById(id).firstElementChild.getBoundingClientRect();
        return window.codepad.underlineBars(id).map((b) => ({
          ...b,
          top: b.top - root.top,
          bottom: b.bottom - root.top,
          left: b.left - root.left,
          right: b.right - root.left,
        }));
      }, id);

    // The box of a line element, relative to the editor's root.
    const boxes = (page, id, selector) =>
      page.evaluate(
        async ([id, selector]) => {
          await window.codepad.frames(2);
          const root = document.getElementById(id).firstElementChild.getBoundingClientRect();
          return [...document.querySelectorAll(`#${id} ${selector}`)].map((el) => {
            const r = el.getBoundingClientRect();
            return {
              top: r.top - root.top,
              bottom: r.bottom - root.top,
              left: r.left - root.left,
              right: r.right - root.left,
            };
          });
        },
        [id, selector],
      );

    test('a solid underline sits under its range, one bar per wrapped row', async () => {
      const { page } = await open();
      await editor(page, 'a', `${'word '.repeat(60)}\nnext`, { softWrap: true });
      await page.evaluate(() =>
        window.views.a.setDecorations(
          [{ kind: 'underline', range: { start: 10, end: 200 }, color: 'red' }],
          -1,
        ),
      );
      const drawn = await bars(page, 'a');
      const [line] = await boxes(page, 'a', '[data-line="0"]');
      const [row, baseline] = await page.evaluate(() => [
        window.views.a.layout.rowHeight,
        window.views.a.baseline,
      ]);
      assert.ok(drawn.length >= 2, `${drawn.length} bars`);
      // The default offset puts the bar 2 px under the baseline on a whole pixel, as native.
      assert.ok(
        Math.abs(drawn[0].top - line.top - Math.round(baseline + 2)) < 0.5,
        JSON.stringify({ bar: drawn[0], line, baseline }),
      );
      for (const b of drawn) {
        assert.ok(b.top > line.top && b.bottom <= line.bottom + 1, JSON.stringify({ b, line }));
        assert.ok(
          b.left >= line.left - 1 && b.right <= line.right + 1,
          JSON.stringify({ b, line }),
        );
        assert.equal(Math.round(b.top - drawn[0].top) % row, 0);
      }
      await page.close();
    });

    test('a wavy underline draws one wave across its range', async () => {
      const { page } = await open();
      await editor(page, 'a', 'let total = 1');
      await page.evaluate(() =>
        window.views.a.setDecorations(
          [{ kind: 'underline', range: { start: 4, end: 9 }, color: 'blue', style: 'wavy' }],
          -1,
        ),
      );
      // The width of columns a to b of line 0, and the line's top and baseline, from the text itself.
      const text = (a, b) =>
        page.evaluate(
          ([a, b]) => {
            const el = document.querySelector('#a [data-line="0"]');
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            const range = document.createRange();
            let at = 0;
            for (let n = walker.nextNode(); n; n = walker.nextNode()) {
              if (a >= at && a <= at + n.data.length) range.setStart(n, a - at);
              if (b >= at && b <= at + n.data.length) range.setEnd(n, b - at);
              at += n.data.length;
            }
            const root = document.getElementById('a').firstElementChild.getBoundingClientRect();
            return {
              width: range.getBoundingClientRect().width,
              top: el.getBoundingClientRect().top - root.top,
              baseline: window.views.a.baseline,
            };
          },
          [a, b],
        );
      let drawn = await bars(page, 'a');
      let range = await text(4, 9);
      assert.equal(drawn.length, 1, JSON.stringify(drawn));
      assert.ok(drawn[0].wavy, 'not a wave');
      assert.ok(
        Math.abs(drawn[0].width - range.width) <= 1,
        `${drawn[0].width} for ${range.width}`,
      );
      // One wavelength of the native wave at thickness 1, its box from a thickness below the bar's top less the swing and the stroke.
      assert.equal(drawn[0].wavelength, 4.375);
      assert.ok(
        Math.abs(drawn[0].top - range.top - (range.baseline + 2 + 1 - 1.875)) < 0.5,
        JSON.stringify({ bar: drawn[0], range }),
      );
      // A short solid underline inside a long wavy one leaves the wave in one piece.
      await page.evaluate(() =>
        window.views.a.setDecorations(
          [
            { kind: 'underline', range: { start: 0, end: 13 }, color: 'blue', style: 'wavy' },
            { kind: 'underline', range: { start: 4, end: 9 }, color: 'red' },
          ],
          -1,
        ),
      );
      drawn = await bars(page, 'a');
      range = await text(0, 13);
      const waves = drawn.filter((b) => b.wavy);
      assert.equal(waves.length, 1, JSON.stringify(drawn));
      assert.ok(
        Math.abs(waves[0].width - range.width) <= 1,
        `${waves[0].width} for ${range.width}`,
      );
      assert.equal(drawn.length, 2, JSON.stringify(drawn));
      await page.close();
    });

    test('an underline across the whole document splits only the drawn lines on a key', async () => {
      const { page } = await open();
      await editor(page, 'a', 'x\n'.repeat(100_000));
      const calls = await page.evaluate(async () => {
        const v = window.views.a;
        const range = { start: 0, end: v.core.length };
        v.setDecorations([{ kind: 'underline', range, color: '#0000ff' }], v.core.revision);
        await window.codepad.frames(2);
        let n = 0;
        const lineStart = v.core.lineStart;
        v.core.lineStart = function (line) {
          n++;
          return lineStart.call(this, line);
        };
        v.apply(() => v.core.insertText('y', 'api'));
        await window.codepad.frames(2);
        delete v.core.lineStart;
        return n;
      });
      assert.ok(calls < 5000, `lineStart calls ${calls}`);
      await page.close();
    });

    test('a typed letter on an underlined line adds no underline element outside its line', async () => {
      const { page } = await open();
      await editor(page, 'a', 'let total = 1\nlet count = 2');
      const seen = await page.evaluate(async () => {
        const v = window.views.a;
        v.setDecorations(
          [
            { kind: 'underline', range: { start: 4, end: 9 }, color: '#ff0000' },
            { kind: 'underline', range: { start: 18, end: 23 }, color: '#0000ff', style: 'wavy' },
          ],
          v.core.revision,
        );
        await window.codepad.frames(2);
        const outside = [];
        const observer = new MutationObserver((list) => {
          for (const m of list) {
            for (const n of m.addedNodes) {
              if (n.nodeType !== 1 || n.closest('[data-line]')) continue;
              if (n.matches('[data-underline]') || n.querySelector('[data-underline]'))
                outside.push(n.outerHTML.slice(0, 60));
            }
          }
        });
        observer.observe(document.getElementById('a'), { childList: true, subtree: true });
        v.apply(() => v.core.replace(0, 0, 'x'));
        await window.codepad.frames(2);
        observer.disconnect();
        return {
          outside,
          inLines: document.querySelectorAll('#a [data-line] [data-underline]').length,
        };
      });
      assert.deepEqual(seen, { outside: [], inLines: 2 });
      await page.close();
    });

    test('a selection over an underlined word draws every box the height of the text', async () => {
      const { page } = await open();
      await editor(page, 'a', 'let total = 1');
      const { boxes, from, to } = await page.evaluate(async () => {
        const v = window.views.a;
        const underline = { start: 4, end: 9 };
        v.setDecorations(
          [{ kind: 'underline', range: underline, color: '#0000ff', style: 'wavy', thickness: 2 }],
          v.core.revision,
        );
        await window.codepad.frames(2);
        v.apply(() => v.core.setSelection(0, 13));
        await window.codepad.frames(2);
        const root = document.getElementById('a').firstElementChild.getBoundingClientRect();
        return {
          boxes: [...document.querySelectorAll('#a [data-selection] > div')].map((d) => {
            const r = d.getBoundingClientRect();
            return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
          }),
          from: v.caretRect(0).x + root.left,
          to: v.caretRect(13).x + root.left,
        };
      });
      assert.ok(boxes.length > 0, 'no selection');
      const spread = (edge) => Math.max(...boxes.map(edge)) - Math.min(...boxes.map(edge));
      // One box or several, they share the text's top and bottom and together cover the selected text.
      assert.ok(spread((b) => b.top) < 0.5 && spread((b) => b.bottom) < 0.5, JSON.stringify(boxes));
      assert.ok(
        Math.min(...boxes.map((b) => b.left)) <= from + 0.5,
        JSON.stringify({ boxes, from }),
      );
      assert.ok(Math.max(...boxes.map((b) => b.right)) >= to - 0.5, JSON.stringify({ boxes, to }));
      await page.close();
    });

    test('a tap at the top of a line under a low underline lands on that line', async () => {
      const { page } = await open();
      await editor(page, 'a', 'aaaa\nbbbb');
      const offset = await page.evaluate(async () => {
        const v = window.views.a;
        v.setDecorations(
          [
            {
              kind: 'underline',
              range: { start: 0, end: 4 },
              color: '#0000ff',
              style: 'wavy',
              thickness: 3,
              offset: 6,
            },
          ],
          v.core.revision,
        );
        await window.codepad.frames(2);
        // The upper line painted last, as a line scrolled in from above is, so its box lies over the next.
        const upper = document.querySelector('#a [data-line="0"]');
        upper.parentElement.append(upper);
        const lower = document.querySelector('#a [data-line="1"]').getBoundingClientRect();
        return v.textOffsetAt(lower.left + 12, lower.top + 1);
      });
      assert.ok(offset >= 5, `offset ${offset}`);
      await page.close();
    });

    test('a click on an empty line puts the caret on it', async () => {
      const { page } = await open();
      await editor(page, 'a', 'import re\n\nTOKEN = 1\n\n\nend');
      for (const line of [1, 3, 4]) {
        const { x, y } = await page.evaluate((line) => {
          const v = window.views.a;
          const first = document.querySelector('#a [data-line="0"]').getBoundingClientRect();
          return {
            x: first.left + 40,
            y: first.top + v.layout.rowHeight * (line + 0.5),
          };
        }, line);
        await page.mouse.click(x, y);
        const head = await page.evaluate(async () => {
          await window.codepad.frames(2);
          const v = window.views.a;
          return v.core.lineAt(v.core.selection.head);
        });
        assert.equal(head, line);
      }
      await page.close();
    });

    test('a tap inside an underlined word puts the caret there', async () => {
      const { page } = await open();
      await editor(page, 'a', 'let total = 1');
      await page.evaluate(async () => {
        const v = window.views.a;
        v.setDecorations(
          [
            { kind: 'underline', range: { start: 4, end: 9 }, color: '#ff0000', style: 'wavy' },
            { kind: 'underline', range: { start: 6, end: 8 }, color: '#0000ff' },
          ],
          v.core.revision,
        );
        await window.codepad.frames(2);
      });
      for (const column of [5, 7]) {
        await clickAt(page, 'a', 0, column);
        const head = await page.evaluate(async () => {
          await window.codepad.frames(2);
          return window.views.a.core.selection.head;
        });
        assert.equal(head, column);
      }
      await page.close();
    });

    test('a line background keeps its element and grows when a key widens the text', async () => {
      const { page } = await open();
      await editor(page, 'a', 'ab\ncd');
      const kept = await page.evaluate(async () => {
        const v = window.views.a;
        v.setDecorations([{ kind: 'lineBackground', line: 1, color: '#ff0000' }], v.core.revision);
        await window.codepad.frames(2);
        const before = document.querySelector('#a [data-line-background]');
        const width = before.getBoundingClientRect().width;
        v.apply(() => v.core.replace(2, 2, 'x'.repeat(200)));
        await window.codepad.frames(2);
        const after = document.querySelector('#a [data-line-background]');
        return [after === before, after.getBoundingClientRect().width > width];
      });
      assert.deepEqual(kept, [true, true]);
      await page.close();
    });

    test('a line background tints every row of its line above the active line', async () => {
      const { page } = await open();
      await editor(page, 'a', `one\n${'word '.repeat(60)}\nthree`, { softWrap: true });
      await page.evaluate(() =>
        window.views.a.setDecorations(
          [{ kind: 'lineBackground', line: 1, color: 'rgb(255, 0, 0)' }],
          -1,
        ),
      );
      const [bg] = await boxes(page, 'a', '[data-line-background]');
      const [line] = await boxes(page, 'a', '[data-line="1"]');
      assert.ok(
        Math.abs(bg.top - line.top) <= 1 && Math.abs(bg.bottom - line.bottom) <= 1,
        JSON.stringify({ bg, line }),
      );
      const above = await page.evaluate(() => {
        const active = document.querySelector('#a [data-active-line]');
        const tint = document.querySelector('#a [data-line-background]');
        return !!(active.compareDocumentPosition(tint) & Node.DOCUMENT_POSITION_FOLLOWING);
      });
      assert.equal(above, true);
      await page.close();
    });

    test('a gap pushes the next line down by rows times the row height and onGapLayout reports it', async () => {
      const { page } = await open();
      await editor(page, 'a', 'a\nb\nc');
      await page.evaluate(() => {
        window.gapsSeen = [];
        window.views.a.setOptions({ onGapLayout: (gaps) => window.gapsSeen.push(gaps) });
        window.views.a.setDecorations([{ kind: 'gap', line: 0, rows: 2 }], -1);
      });
      const [first] = await boxes(page, 'a', '[data-line="0"]');
      const [second] = await boxes(page, 'a', '[data-line="1"]');
      const row = await page.evaluate(() => window.views.a.layout.rowHeight);
      assert.ok(
        Math.abs(second.top - first.top - 3 * row) <= 1,
        `${second.top - first.top} for ${3 * row}`,
      );
      const last = await page.evaluate(() => window.gapsSeen.at(-1));
      assert.equal(last.length, 1);
      assert.equal(last[0].line, 0);
      assert.ok(Math.abs(last[0].rect.y - (first.top + row)) <= 1, JSON.stringify(last[0]));
      assert.equal(last[0].rect.height, 2 * row);
      assert.equal(last[0].rect.x, 0);
      await page.close();
    });

    test('a gap scrolled into view fires onGapLayout again', async () => {
      const { page } = await open();
      await editor(page, 'a', Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n'));
      const before = await page.evaluate(async () => {
        window.gapsSeen = [];
        window.views.a.setOptions({ onGapLayout: (gaps) => window.gapsSeen.push(gaps) });
        window.views.a.setDecorations([{ kind: 'gap', line: 150, rows: 2 }], -1);
        await window.codepad.frames(2);
        return { count: window.gapsSeen.length, y: window.gapsSeen.at(-1)[0].rect.y };
      });
      const after = await page.evaluate(async () => {
        window.views.a.scrollToLine(140);
        await window.codepad.frames(3);
        return { count: window.gapsSeen.length, y: window.gapsSeen.at(-1)[0].rect.y };
      });
      assert.ok(after.count > before.count, JSON.stringify({ before, after }));
      assert.ok(after.y < before.y, JSON.stringify({ before, after }));
      await page.close();
    });

    test('getGapRect is null for a line with no gap', async () => {
      const { page } = await open();
      await editor(page, 'a', 'a\nb\nc');
      const rects = await page.evaluate(async () => {
        window.views.a.setDecorations([{ kind: 'gap', line: 0, rows: 1 }], -1);
        await window.codepad.frames(2);
        return [window.views.a.gapRect(0), window.views.a.gapRect(1)];
      });
      assert.notEqual(rects[0], null);
      assert.equal(rects[1], null);
      await page.close();
    });

    test('a gap under the last line grows the content height', async () => {
      const { page } = await open();
      await editor(page, 'a', 'a\nb');
      const grew = await page.evaluate(async () => {
        const v = window.views.a;
        await window.codepad.frames(1);
        const before = v.layout.contentHeight;
        v.setDecorations([{ kind: 'gap', line: 1, rows: 3 }], -1);
        await window.codepad.frames(2);
        return { before, after: v.layout.contentHeight, row: v.layout.rowHeight };
      });
      assert.equal(grew.after - grew.before, 3 * grew.row);
      await page.close();
    });

    test('a click inside a gap leaves the caret where it was', async () => {
      const { page } = await open();
      await editor(page, 'a', 'abc\ndef');
      await page.evaluate(async () => {
        const v = window.views.a;
        v.setDecorations([{ kind: 'gap', line: 0, rows: 3 }], -1);
        v.apply(() => v.core.setSelection(1, 1));
        await window.codepad.frames(2);
      });
      const [first] = await boxes(page, 'a', '[data-line="0"]');
      const row = await page.evaluate(() => window.views.a.layout.rowHeight);
      const root = await page.evaluate(() => {
        const r = document.getElementById('a').firstElementChild.getBoundingClientRect();
        return { left: r.left, top: r.top };
      });
      await page.mouse.click(root.left + first.left + 10, root.top + first.top + 2.5 * row);
      assert.equal(await page.evaluate(() => window.views.a.core.selection.head), 1);
      await page.close();
    });

    test('decorations made for an older revision follow the edits since', async () => {
      const { page } = await open();
      await editor(page, 'a', 'hello world');
      const range = await page.evaluate(() => {
        const v = window.views.a;
        const old = v.core.revision;
        v.apply(() => v.core.replace(0, 0, 'XX'));
        v.setDecorations([{ kind: 'underline', range: { start: 6, end: 11 }, color: 'red' }], old);
        return v.core.decorations()[0].range;
      });
      assert.deepEqual(range, { start: 8, end: 13 });
      await page.close();
    });

    test('decorations for a revision more than 256 edits back keep the current set', async () => {
      const { page } = await open();
      await editor(page, 'a', 'hello');
      const kept = await page.evaluate(() => {
        const v = window.views.a;
        const old = v.core.revision;
        v.setDecorations([{ kind: 'lineBackground', line: 0, color: 'red' }], -1);
        for (let i = 0; i < 300; i++) v.apply(() => v.core.replace(0, 0, 'x'));
        v.setDecorations([{ kind: 'gap', line: 0, rows: 2 }], old);
        return v.core.decorations().map((d) => d.kind);
      });
      assert.deepEqual(kept, ['lineBackground']);
      await page.close();
    });

    test('matches paint under the text and the one equal to the selection in the active color', async () => {
      const { page } = await open();
      await editor(page, 'a', 'ab ab ab');
      const painted = await page.evaluate(async () => {
        const v = window.views.a;
        await v.setSearch({ text: 'ab' });
        await v.findNext();
        await window.codepad.frames(2);
        return {
          all: document.querySelectorAll('#a [data-match]').length,
          active: document.querySelectorAll('#a [data-match-active]').length,
        };
      });
      assert.deepEqual(painted, { all: 3, active: 1 });
      await page.close();
    });

    test('setSearch resolves the count and limited', async () => {
      const { page } = await open();
      await editor(page, 'a', 'ab ab ab');
      const result = await page.evaluate(() => window.views.a.setSearch({ text: 'ab' }));
      assert.deepEqual(result, { count: 3, limited: false });
      await page.close();
    });

    test('setSearch with a bad regex rejects with the message, clears the painted matches, and findNext then resolves null', async () => {
      const { page } = await open();
      await editor(page, 'a', 'ab ab ab');
      const out = await page.evaluate(async () => {
        const v = window.views.a;
        await v.setSearch({ text: 'ab' });
        let message = '';
        try {
          await v.setSearch({ text: '(', regex: true });
        } catch (e) {
          message = e.message;
        }
        await window.codepad.frames(2);
        return {
          message,
          painted: document.querySelectorAll('#a [data-match]').length,
          hit: await v.findNext(),
        };
      });
      assert.ok(out.message.length > 0, 'no message');
      assert.equal(out.painted, 0);
      assert.equal(out.hit, null);
      await page.close();
    });

    test('findNext after an edit waits for fresh matches and selects one in the new text', async () => {
      const { page } = await open();
      await editor(page, 'a', 'x ab');
      const out = await page.evaluate(async () => {
        const v = window.views.a;
        await v.setSearch({ text: 'ab' });
        v.apply(() => v.core.replace(0, 0, 'ab '));
        v.apply(() => v.core.setSelection(0, 0));
        const hit = await v.findNext();
        return { hit, selection: v.core.selection };
      });
      assert.deepEqual(out.hit, { index: 0, total: 2 });
      assert.deepEqual(out.selection, { anchor: 0, head: 2 });
      await page.close();
    });

    test('replaceAll is one undo step and resolves with the count', async () => {
      const { page } = await open();
      await editor(page, 'a', 'ab ab ab');
      const out = await page.evaluate(async () => {
        const v = window.views.a;
        await v.setSearch({ text: 'ab' });
        const n = await v.replaceAll('X');
        const after = v.core.text();
        v.apply(() => v.core.undo());
        return { n, after, undone: v.core.text() };
      });
      assert.deepEqual(out, { n: 3, after: 'X X X', undone: 'ab ab ab' });
      await page.close();
    });

    test('replaceCurrent is false when the selection is not a match', async () => {
      const { page } = await open();
      await editor(page, 'a', 'ab ab');
      const replaced = await page.evaluate(async () => {
        const v = window.views.a;
        await v.setSearch({ text: 'ab' });
        return v.replaceCurrent('X');
      });
      assert.equal(replaced, false);
      assert.equal(await textOf(page, 'a'), 'ab ab');
      await page.close();
    });

    test('clearSearch removes the painted matches', async () => {
      const { page } = await open();
      await editor(page, 'a', 'ab ab');
      const painted = await page.evaluate(async () => {
        const v = window.views.a;
        await v.setSearch({ text: 'ab' });
        await window.codepad.frames(2);
        const before = document.querySelectorAll('#a [data-match]').length;
        await v.clearSearch();
        await window.codepad.frames(2);
        return [before, document.querySelectorAll('#a [data-match]').length];
      });
      assert.deepEqual(painted, [2, 0]);
      await page.close();
    });

    test('frames keep landing while another editor scans a long text', async () => {
      const { page } = await open();
      await editor(page, 'a', 'one');
      await editor(page, 'b', Array.from({ length: 20000 }, () => 'word '.repeat(20)).join('\n'));
      const out = await page.evaluate(async () => {
        let frames = 0;
        let longest = 0;
        let last = performance.now();
        let counting = true;
        const tick = (t) => {
          frames++;
          longest = Math.max(longest, t - last);
          last = t;
          if (counting) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        const result = await window.views.b.setSearch({ text: '\\w+', regex: true });
        counting = false;
        return { frames, longest, count: result.count };
      });
      assert.equal(out.count, 400000);
      assert.ok(out.frames >= 5, JSON.stringify(out));
      assert.ok(out.longest < 100, JSON.stringify(out));
      await page.close();
    });

    test('matchBrackets draws the pair next to the caret and nothing when off', async () => {
      const { page } = await open();
      await editor(page, 'a', '(a [b] c)');
      const counts = await page.evaluate(async () => {
        const v = window.views.a;
        v.apply(() => v.core.setSelection(1, 1));
        await window.codepad.frames(2);
        const on = document.querySelectorAll('#a [data-bracket]').length;
        v.setOptions({ matchBrackets: false });
        await window.codepad.frames(2);
        return [on, document.querySelectorAll('#a [data-bracket]').length];
      });
      assert.deepEqual(counts, [2, 0]);
      await page.close();
    });

    test('a bracket inside a string has no pair once the snapshot is in', async () => {
      const { page } = await open();
      await editor(page, 'a', 'x = "(" + y)');
      const count = await page.evaluate(async () => {
        const v = window.views.a;
        v.setLanguage('python');
        await window.codepad.until(() => v.core.snapshot !== 0);
        v.apply(() => v.core.setSelection(6, 6));
        await window.codepad.frames(3);
        return document.querySelectorAll('#a [data-bracket]').length;
      });
      assert.equal(count, 0);
      await page.close();
    });

    test('matches, the bracket pair and underlines follow the text when the gutter, a gap, the font size, the top inset or the theme changes', async () => {
      const { page } = await open();
      await editor(page, 'a', 'x\n(ab) ab', { lineNumbers: false });
      const drift = await page.evaluate(async () => {
        const v = window.views.a;
        const { frames, githubLight } = window.codepad;
        // The page box of the text from column start to end on line 1.
        const textBox = (start, end) => {
          const node = document.querySelector('#a [data-line="1"]');
          const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
          const range = document.createRange();
          let at = 0;
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            if (start >= at && start <= at + n.data.length) range.setStart(n, start - at);
            if (end >= at && end <= at + n.data.length) range.setEnd(n, end - at);
            at += n.data.length;
          }
          return range.getBoundingClientRect();
        };
        const off = () => {
          const match = document.querySelector('#a [data-match]').getBoundingClientRect();
          const bracket = document.querySelector('#a [data-bracket]').getBoundingClientRect();
          const [line] = window.codepad.underlineBars('a');
          const ab = textBox(1, 3);
          const open = textBox(0, 1);
          const under = textBox(5, 7);
          return Math.max(
            Math.abs(match.left - ab.left),
            Math.abs(match.top - ab.top),
            Math.abs(match.width - ab.width),
            Math.abs(bracket.left - open.left),
            Math.abs(bracket.top - open.top),
            Math.abs(bracket.height - open.height),
            Math.abs(line.left - under.left),
            Math.abs(line.width - under.width),
            line.top > under.bottom + 8 || line.top < under.top ? 99 : 0,
          );
        };
        const underline = { kind: 'underline', range: { start: 7, end: 9 }, color: '#0000ff' };
        v.setDecorations([underline], v.core.revision);
        await v.setSearch({ text: 'ab' });
        v.apply(() => v.core.setSelection(3, 3));
        await frames(2);
        const before = off();
        v.setOptions({ lineNumbers: true });
        await frames(2);
        const gutter = off();
        v.setDecorations([underline, { kind: 'gap', line: 0, rows: 2 }], v.core.revision);
        await frames(2);
        const gap = off();
        v.setOptions({ fontSize: 22 });
        await frames(2);
        const font = off();
        const textTop = textBox(1, 3).top;
        v.setOptions({ contentInsets: { top: 30 } });
        await frames(2);
        const inset = off();
        const moved = textBox(1, 3).top - textTop;
        v.setOptions({ theme: { ...githubLight, searchMatch: '#ff0000' } });
        await frames(2);
        const color = getComputedStyle(document.querySelector('#a [data-match]')).backgroundColor;
        return { before, gutter, gap, font, inset, moved, color };
      });
      assert.ok(drift.before < 1, `before ${drift.before}`);
      assert.ok(drift.gutter < 1, `after the gutter ${drift.gutter}`);
      assert.ok(drift.gap < 1, `after the gap ${drift.gap}`);
      assert.ok(drift.font < 1, `after the font size ${drift.font}`);
      assert.equal(Math.round(drift.moved), 30);
      assert.ok(drift.inset < 1, `after the top inset ${drift.inset}`);
      assert.equal(drift.color, 'rgb(255, 0, 0)');
      await page.close();
    });

    // Every 'ab' on the drawn lines of host a has a match mark on it and the second 'ab' of a line an underline, and no mark sits anywhere else.
    async function marksOnText(page) {
      return page.evaluate(() => {
        const marks = (s) =>
          [...document.querySelectorAll(`#a ${s}`)].map((m) => m.getBoundingClientRect());
        const matches = marks('[data-match]');
        const unders = window.codepad.underlineBars('a');
        let missing = 0;
        let wantMatches = 0;
        let wantUnders = 0;
        for (const el of document.querySelectorAll('#a [data-line]')) {
          const text = el.textContent;
          let nth = 0;
          for (let col = text.indexOf('ab'); col >= 0; col = text.indexOf('ab', col + 2), nth++) {
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            const range = document.createRange();
            let at = 0;
            for (let n = walker.nextNode(); n; n = walker.nextNode()) {
              if (col >= at && col <= at + n.data.length) range.setStart(n, col - at);
              if (col + 2 >= at && col + 2 <= at + n.data.length) range.setEnd(n, col + 2 - at);
              at += n.data.length;
            }
            const r = range.getBoundingClientRect();
            wantMatches++;
            if (!matches.some((m) => Math.abs(m.left - r.left) < 1 && Math.abs(m.top - r.top) < 1))
              missing++;
            if (nth !== 1) continue;
            wantUnders++;
            const under = (u) =>
              Math.abs(u.left - r.left) < 1 && u.top >= r.top && u.top < r.bottom + 8;
            if (!unders.some(under)) missing++;
          }
        }
        return {
          missing,
          extraMatches: matches.length - wantMatches,
          extraUnders: unders.length - wantUnders,
        };
      });
    }
    const ON_TEXT = { missing: 0, extraMatches: 0, extraUnders: 0 };

    // Lines of 'ab ab' indented by 0 to 3 spaces, so a mark left on another row misses its text, the second 'ab' underlined, and a search for 'ab'.
    async function markEveryLine(page, lines) {
      const rows = Array.from({ length: lines }, (_, i) => `${' '.repeat(i % 4)}ab ab`);
      await editor(page, 'a', rows.join('\n'));
      await page.evaluate(async (rows) => {
        const v = window.views.a;
        const items = [];
        let start = 0;
        for (const row of rows) {
          const at = start + row.lastIndexOf('ab');
          items.push({ kind: 'underline', range: { start: at, end: at + 2 }, color: '#00f' });
          start += row.length + 1;
        }
        v.setDecorations(items, v.core.revision);
        await v.setSearch({ text: 'ab' });
        await window.codepad.frames(2);
      }, rows);
    }

    test('a typed letter keeps the match and underline marks of the other lines', async () => {
      const { page } = await open();
      await markEveryLine(page, 6);
      const kept = await page.evaluate(async () => {
        const v = window.views.a;
        const all = () => [...document.querySelectorAll('#a [data-match], #a [data-underline]')];
        const before = all();
        for (const m of before) m.__kept = true;
        const at = v.core.lineStart(2);
        v.apply(() => v.core.replace(at, at, 'x'));
        await window.codepad.frames(3);
        return [before.length, all().filter((m) => m.__kept).length];
      });
      // The edited line's matches move with its text. Its underline is painted with the text and stays.
      assert.deepEqual(kept, [18, 16]);
      assert.deepEqual(await marksOnText(page), ON_TEXT);
      await page.close();
    });

    test('marks sit on their text in the frame after an Enter above, a gap and a scroll out and back', async () => {
      const { page } = await open();
      await markEveryLine(page, 40);
      assert.deepEqual(await marksOnText(page), ON_TEXT);
      await page.evaluate(() => {
        const v = window.views.a;
        v.apply(() => v.core.replace(0, 0, '\n'));
        v.draw();
      });
      assert.deepEqual(await marksOnText(page), ON_TEXT, 'after an Enter above');
      await page.evaluate(() => {
        const v = window.views.a;
        const items = v.core.decorations();
        v.setDecorations([...items, { kind: 'gap', line: 0, rows: 2 }], v.core.revision);
        v.draw();
      });
      assert.deepEqual(await marksOnText(page), ON_TEXT, 'after a gap');
      await page.evaluate(async () => {
        const v = window.views.a;
        v.scroller.scrollTop = 100000;
        v.draw();
        await window.codepad.frames(1);
        v.scroller.scrollTop = 0;
        v.draw();
      });
      assert.deepEqual(await marksOnText(page), ON_TEXT, 'after a scroll out and back');
      await page.close();
    });

    test('a long line below the page fold paints its matches once the page scrolls to them', async () => {
      const { page } = await open();
      await page.evaluate(() => {
        document.body.style.paddingTop = `${window.innerHeight - 100}px`;
      });
      await editor(page, 'a', 'ab '.repeat(3000), { softWrap: true });
      const low = await page.evaluate(async () => {
        const v = window.views.a;
        // Marks in the lowest 60 px of the editor.
        const low = () => {
          const root = document.getElementById('a').getBoundingClientRect();
          return [...document.querySelectorAll('#a [data-match]')].filter((m) => {
            const r = m.getBoundingClientRect();
            return r.top > root.bottom - 60 && r.top < root.bottom;
          }).length;
        };
        await v.setSearch({ text: 'ab' });
        await window.codepad.frames(2);
        const folded = low();
        window.scrollTo(0, 400);
        await window.codepad.frames(3);
        return [folded, low()];
      });
      assert.equal(low[0], 0, 'below the fold before the scroll');
      assert.ok(low[1] > 0, `after the scroll ${low[1]}`);
      await page.close();
    });

    test('long lines paint only the matches in view, and new ones as the editor scrolls', async () => {
      const { page } = await open();
      await editor(page, 'a', 'ab '.repeat(3000), { softWrap: true });
      // Three unwrapped lines, so the middle one sits between the first and last offsets on screen.
      await editor(page, 'b', Array(3).fill('ab '.repeat(3000)).join('\n'));
      const painted = await page.evaluate(async () => {
        const { a, b } = window.views;
        await Promise.all([a.setSearch({ text: 'ab' }), b.setSearch({ text: 'ab' })]);
        await window.codepad.frames(2);
        const count = (id) => document.querySelectorAll(`#${id} [data-match]`).length;
        // Marks inside the host's box, so a mark scrolled out of view does not count.
        const inBox = (id) => {
          const root = document.getElementById(id).getBoundingClientRect();
          return [...document.querySelectorAll(`#${id} [data-match]`)].filter((m) => {
            const r = m.getBoundingClientRect();
            return (
              r.bottom > root.top &&
              r.top < root.bottom &&
              r.right > root.left &&
              r.left < root.right
            );
          }).length;
        };
        const wrapped = count('a');
        const unwrapped = count('b');
        a.scroller.scrollTop = 1500;
        b.scroller.scrollLeft = 4000;
        await window.codepad.frames(3);
        return {
          wrapped,
          unwrapped,
          inA: inBox('a'),
          inB: inBox('b'),
          scrolledA: count('a'),
          scrolledB: count('b'),
        };
      });
      assert.ok(painted.wrapped < 500, `wrapped ${painted.wrapped}`);
      assert.ok(painted.scrolledA < 500, `wrapped after the scroll ${painted.scrolledA}`);
      assert.ok(painted.unwrapped < 300, `unwrapped ${painted.unwrapped}`);
      assert.ok(painted.inA > 0, `marks in view after the scroll down ${painted.inA}`);
      assert.ok(painted.inB > 0, `marks in view after the scroll right ${painted.inB}`);
      assert.ok(painted.scrolledB < 300, `unwrapped after the scroll ${painted.scrolledB}`);
      await page.close();
    });

    test('one match over a long wrapped line marks only the rows in view, and the rows a scroll brings in', async () => {
      const { page } = await open();
      await editor(page, 'a', 'a'.repeat(100_000), { softWrap: true });
      const out = await page.evaluate(async () => {
        const v = window.views.a;
        await v.setSearch({ text: 'a+', regex: true });
        await window.codepad.frames(2);
        const marks = () => [...document.querySelectorAll('#a [data-match]')];
        // Whether the first and last visible rows of the line each sit under a mark.
        const covered = () => {
          const root = document.getElementById('a').getBoundingClientRect();
          const line = document.querySelector('#a [data-line="0"]').getBoundingClientRect();
          const rects = marks().map((m) => m.getBoundingClientRect());
          const at = (y) => rects.some((r) => r.top <= y && r.bottom >= y);
          const half = v.rowHeight / 2;
          return [
            at(Math.max(root.top, line.top) + half),
            at(Math.min(root.bottom, line.bottom) - half),
          ];
        };
        const lineTop = () =>
          document.querySelector('#a [data-line="0"]').getBoundingClientRect().top;
        const first = marks().length;
        const top = covered();
        const before = lineTop();
        v.scroller.scrollTop = 20_000;
        await window.codepad.frames(3);
        return {
          first,
          top,
          moved: before - lineTop(),
          scrolled: marks().length,
          after: covered(),
        };
      });
      assert.ok(out.first < 200, `marks before the scroll ${out.first}`);
      assert.deepEqual(out.top, [true, true]);
      assert.ok(out.moved > 10_000, `the line moved ${out.moved} px`);
      assert.ok(out.scrolled < 200, `marks after the scroll ${out.scrolled}`);
      assert.deepEqual(out.after, [true, true]);
      await page.close();
    });

    test('replacing a match with the same text keeps a caret on its line', async () => {
      const { page } = await open();
      await editor(page, 'a', 'foo = 1\nbar = foo\n');
      const caret = await page.evaluate(async () => {
        const v = window.views.a;
        v.setLanguage('python');
        await window.codepad.until(() => v.core.snapshot !== 0);
        await window.codepad.frames(2);
        v.apply(() => v.core.replace(0, 3, 'foo'));
        // The parse of the new revision lands before the next frame draws.
        while (v.core.m._cpw_pump(1000, 0) > 0);
        await window.codepad.frames(3);
        v.apply(() => v.core.setSelection(2, 2));
        await window.codepad.frames(2);
        return v.caretRect(2);
      });
      assert.notEqual(caret, null);
      await page.close();
    });

    test('ref copy puts the selection on the clipboard', async () => {
      // Playwright grants clipboard permissions in Chromium only.
      if (engine !== chromium) return;
      const { page } = await open();
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      await editor(page, 'a', 'hello world');
      const text = await page.evaluate(async () => {
        const v = window.views.a;
        v.apply(() => v.core.setSelection(0, 5));
        await v.copySelection();
        return navigator.clipboard.readText();
      });
      assert.equal(text, 'hello');
      await page.close();
    });

    // Swaps the page clipboard for one whose write and read wait until window.release() runs.
    const slowClipboard = (page) =>
      page.evaluate(() => {
        let release = () => {};
        window.release = () => release();
        const wait = (value) =>
          new Promise((resolve) => {
            release = () => resolve(value);
          });
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: { writeText: () => wait(undefined), readText: () => wait('XYZ') },
        });
      });

    test('ref cut deletes nothing when the selection moves while the clipboard write is pending', async () => {
      const { page } = await open();
      await editor(page, 'a', 'hello world');
      await slowClipboard(page);
      const text = await page.evaluate(async () => {
        const v = window.views.a;
        v.apply(() => v.core.setSelection(0, 5));
        const cut = v.cutSelection();
        v.apply(() => v.core.setSelection(6, 11));
        window.release();
        await cut;
        return v.core.text();
      });
      assert.equal(text, 'hello world');
      await page.close();
    });

    test('paste edits nothing when the selection moves while the clipboard read is pending', async () => {
      const { page } = await open();
      await editor(page, 'a', 'hello world');
      await slowClipboard(page);
      const text = await page.evaluate(async () => {
        const v = window.views.a;
        v.apply(() => v.core.setSelection(0, 5));
        const paste = v.pasteClipboard();
        v.apply(() => v.core.setSelection(6, 11));
        window.release();
        await paste;
        return v.core.text();
      });
      assert.equal(text, 'hello world');
      await page.close();
    });

    test('ref cut and paste edit nothing when readOnly turns on while the clipboard is pending', async () => {
      const { page } = await open();
      await editor(page, 'a', 'hello world');
      await slowClipboard(page);
      const texts = await page.evaluate(async () => {
        const v = window.views.a;
        v.apply(() => v.core.setSelection(0, 5));
        const cut = v.cutSelection();
        v.setOptions({ readOnly: true });
        window.release();
        await cut;
        const afterCut = v.core.text();
        v.setOptions({ readOnly: false });
        const paste = v.pasteClipboard();
        v.setOptions({ readOnly: true });
        window.release();
        await paste;
        return [afterCut, v.core.text()];
      });
      assert.deepEqual(texts, ['hello world', 'hello world']);
      await page.close();
    });

    test('ref cut under readOnly changes nothing', async () => {
      const { page } = await open();
      await editor(page, 'a', 'hello world', { readOnly: true });
      const text = await page.evaluate(async () => {
        const v = window.views.a;
        v.apply(() => v.core.setSelection(0, 5));
        await v.cutSelection();
        return v.core.text();
      });
      assert.equal(text, 'hello world');
      await page.close();
    });

    test('ref paste inserts the clipboard text as one undo step', async () => {
      if (engine !== chromium) return;
      const { page } = await open();
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      await editor(page, 'a', 'ab');
      const out = await page.evaluate(async () => {
        const v = window.views.a;
        await navigator.clipboard.writeText('XYZ');
        v.apply(() => v.core.setSelection(1, 1));
        await v.pasteClipboard();
        const pasted = v.core.text();
        v.apply(() => v.core.undo());
        return [pasted, v.core.text()];
      });
      assert.deepEqual(out, ['aXYZb', 'ab']);
      await page.close();
    });

    test('ref copy rejects with the secure origin error when navigator.clipboard is missing', async () => {
      const { page } = await open();
      await editor(page, 'a', 'hello');
      const message = await page.evaluate(async () => {
        Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
        const v = window.views.a;
        v.apply(() => v.core.setSelection(0, 5));
        try {
          await v.copySelection();
          return '';
        } catch (e) {
          return e.message;
        }
      });
      assert.match(message, /secure origin/);
      await page.close();
    });

    // Starts an animated scroll to line, runs before() two frames in, and returns the scroll then and after it ends.
    const animate = (page, line, before) =>
      page.evaluate(
        async ([line, before]) => {
          const v = window.views.a;
          const scroller = document.querySelector('#a [data-scroller]');
          v.scrollToLine(line, true);
          await window.codepad.frames(2);
          const mid = scroller.scrollTop;
          if (before === 'setText') v.setText('new\ntext', false);
          if (before === 'wheel')
            scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -10, bubbles: true }));
          await new Promise((r) => setTimeout(r, 400));
          await window.codepad.frames(2);
          return { mid, end: scroller.scrollTop, target: v.layout.rowHeight * line };
        },
        [line, before],
      );
    const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n');

    test('an animated scrollToLine ends with the line at the top', async () => {
      const { page } = await open();
      await editor(page, 'a', lines(300));
      const out = await animate(page, 100, '');
      assert.ok(out.mid > 0 && out.mid < out.target, JSON.stringify(out));
      assert.equal(out.end, out.target);
      await page.close();
    });

    test('setText during an animated scrollToLine leaves the new text at the top', async () => {
      const { page } = await open();
      await editor(page, 'a', lines(300));
      const out = await animate(page, 200, 'setText');
      assert.equal(out.end, 0, JSON.stringify(out));
      assert.equal(await textOf(page, 'a'), 'new\ntext');
      await page.close();
    });

    test('a wheel scroll during the animation stops it', async () => {
      const { page } = await open();
      await editor(page, 'a', lines(300));
      const out = await animate(page, 200, 'wheel');
      assert.ok(out.end < out.target * 0.9, JSON.stringify(out));
      await page.close();
    });

    test('an onContentSizeChange that throws in one editor still lets the other draw', async () => {
      const { page, errors } = await open();
      await editor(page, 'a', 'one');
      await editor(page, 'b', 'two');
      const drawn = await page.evaluate(async () => {
        const [a, b] = [window.views.a, window.views.b];
        a.setOptions({
          onContentSize: () => {
            throw new Error('size boom');
          },
        });
        // a draws first in the page's frame, and its new gap changes its content size.
        a.setDecorations([{ kind: 'gap', line: 0, rows: 2 }], -1);
        b.setDecorations([{ kind: 'lineBackground', line: 0, color: 'red' }], -1);
        for (let i = 0; i < 20; i++) {
          if (document.querySelector('#b [data-line-background]')) return true;
          await new Promise((r) => requestAnimationFrame(r));
        }
        return false;
      });
      assert.equal(drawn, true);
      assert.ok(
        errors.some((e) => /size boom/.test(e)),
        String(errors),
      );
      await page.close();
    });

    test('an onReady that throws still autofocuses', async () => {
      const { page, errors } = await open();
      const focused = await page.evaluate(async () => {
        const { EditorView, loadCore, until } = window.codepad;
        const view = new EditorView(document.getElementById('a'), await loadCore(), 'abc');
        view.setOptions({
          autoFocus: true,
          onFirstDraw: () => {
            throw new Error('ready boom');
          },
        });
        window.views = { a: view };
        await until(() => document.querySelector('#a [data-line="0"]'));
        await window.codepad.frames(2);
        return document.activeElement === document.querySelector('#a textarea');
      });
      assert.equal(focused, true);
      assert.ok(
        errors.some((e) => /ready boom/.test(e)),
        String(errors),
      );
      await page.close();
    });

    test('a caret moved below the page fold with scrolling off scrolls the page to it', async () => {
      const { page } = await open();
      await editor(page, 'a', lines(200), { scrollEnabled: false });
      await page.evaluate(async () => {
        const v = window.views.a;
        v.apply(() => v.core.setSelection(v.core.lineStart(150), v.core.lineStart(150)));
        v.focus();
        await window.codepad.frames(2);
      });
      await page.keyboard.press('ArrowDown');
      const top = await page.evaluate(async () => {
        await window.codepad.frames(3);
        return document.querySelector('#a [data-caret]').getBoundingClientRect().top;
      });
      const height = await page.evaluate(() => window.innerHeight);
      assert.ok(top >= 0 && top < height, `caret at ${top} of ${height}`);
      await page.close();
    });

    test('a historyUndo beforeinput undoes in the core and the textarea follows', async () => {
      const { page } = await open();
      await editor(page, 'a', 'abc');
      await clickAt(page, 'a', 0, 3);
      await page.keyboard.type('x');
      const out = await page.evaluate(async () => {
        const ta = document.querySelector('#a textarea');
        const ev = new InputEvent('beforeinput', {
          inputType: 'historyUndo',
          cancelable: true,
          bubbles: true,
        });
        const prevented = !ta.dispatchEvent(ev);
        await window.codepad.frames(2);
        return { text: window.views.a.core.text(), textarea: ta.value, prevented };
      });
      assert.deepEqual(out, { text: 'abc', textarea: 'abc', prevented: true });
      await page.close();
    });

    test('the frame after a letter, an Enter and a joining Backspace keeps the keyword colors', async () => {
      const { page } = await open();
      await page.evaluate(async () => {
        const { EditorView, ensureLanguage, loadCore, until } = window.codepad;
        await ensureLanguage('python');
        const host = document.getElementById('a');
        const view = new EditorView(host, await loadCore(), 'def a():\n    return b\n');
        view.setLanguage('python');
        window.views = { a: view };
        await until(() => host.querySelector('[data-line="1"] span'));
      });
      await clickAt(page, 'a', 0, 8);
      const result = await page.evaluate(async (keyword) => {
        const v = window.views.a;
        const colored = (line) =>
          [...document.querySelectorAll(`#a [data-line="${line}"] span`)].filter(
            (s) => getComputedStyle(s).color === keyword,
          ).length;
        const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
        const out = {};
        v.apply(() => v.core.typeText('x'));
        await nextFrame();
        out.letter = colored(0);
        v.apply(() => v.core.setSelection(21, 21));
        await window.codepad.frames(2);
        v.apply(() => v.core.insertNewline());
        await nextFrame();
        out.enter = colored(1);
        await window.codepad.frames(2);
        const joinFrom = v.core.lineEnd(1);
        v.apply(() => v.core.replace(joinFrom, v.core.selection.head, ''));
        await nextFrame();
        out.join = colored(1);
        out.text = v.core.text();
        return out;
      }, KEYWORD);
      assert.deepEqual(result, {
        letter: 1,
        enter: 1,
        join: 1,
        text: 'def a():x\n    return b\n',
      });
      await page.close();
    });

    test('two edits before a frame and a join under a blank line keep the keyword colors', async () => {
      const { page } = await open();
      const result = await page.evaluate(async (keyword) => {
        const { EditorView, ensureLanguage, frames, loadCore, until } = window.codepad;
        await ensureLanguage('python');
        const host = document.getElementById('a');
        const v = new EditorView(
          host,
          await loadCore(),
          'def a():\n    pass\n\ndef c():\n    pass\n',
        );
        v.setLanguage('python');
        await until(() => host.querySelector('[data-line="3"] span'));
        const colored = (line) =>
          [...host.querySelectorAll(`[data-line="${line}"] span`)].filter(
            (s) => getComputedStyle(s).color === keyword,
          ).length;
        const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
        v.apply(() => v.core.setSelection(8, 8));
        await frames(2);
        v.apply(() => v.core.typeText('x'));
        v.apply(() => v.core.typeText('y'));
        await nextFrame();
        const twice = colored(0);
        await frames(3);
        const blank = v.core.lineEnd(2);
        v.apply(() => v.core.replace(blank, blank + 1, ''));
        await nextFrame();
        return { twice, join: colored(2), text: v.core.text() };
      }, KEYWORD);
      assert.deepEqual(result, {
        twice: 1,
        join: 1,
        text: 'def a():xy\n    pass\ndef c():\n    pass\n',
      });
      await page.close();
    });

    test('PageDown moves by the visible rows', async () => {
      const { page } = await open();
      await editor(page, 'a', Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n'));
      await clickAt(page, 'a', 0, 0);
      // The page the key moves by, read once the first frames have settled the scrollbars.
      const rows = await page.evaluate(async () => {
        await window.codepad.frames(3);
        const v = window.views.a;
        return Math.floor(v.layout.viewportHeight / v.layout.rowHeight);
      });
      await page.keyboard.press('PageDown');
      const result = await page.evaluate(async () => {
        const v = window.views.a;
        await window.codepad.frames(2);
        const caret = v.caretRect(v.core.selection.head);
        return {
          line: v.core.lineAt(v.core.selection.head),
          y: caret?.y ?? null,
        };
      });
      assert.equal(result.line, rows);
      assert.ok(result.y !== null && result.y >= 0 && result.y < 300, `caret y ${result.y}`);
      await page.close();
    });

    test('a caret move after an edit to a line not drawn measures its new text', async () => {
      const { page } = await open();
      await editor(page, 'a', Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n'), {
        softWrap: true,
      });
      const line = await page.evaluate(() => {
        const v = window.views.a;
        v.moveCaret('pageDown', false);
        v.moveCaret('pageDown', false);
        const at = v.core.lineAt(v.core.selection.head);
        const start = v.core.lineStart(at);
        v.apply(() => v.core.replace(start, v.core.lineEnd(at), 'x'.repeat(300)));
        v.apply(() => v.core.setSelection(start + 20, start + 20));
        v.moveCaret('down', false);
        return { at, now: v.core.lineAt(v.core.selection.head) };
      });
      assert.equal(line.now, line.at);
      await page.close();
    });

    test('ArrowDown into right-to-left text lands on the nearest column', async () => {
      const { page } = await open();
      await editor(page, 'a', 'abcdefghijklmnopq\nab مرحبا بالعالم cd');
      const columns = await page.evaluate(() => {
        const v = window.views.a;
        const out = [];
        for (let c = 4; c <= 15; c++) {
          v.apply(() => v.core.setSelection(c, c));
          const goal = v.caretRect(c).x;
          v.moveCaret('down', false);
          const start = v.core.lineStart(1);
          const x = (o) => v.caretRect(o).x;
          let best = Infinity;
          for (let o = start; o <= v.core.lineEnd(1); o++)
            best = Math.min(best, Math.abs(x(o) - goal));
          out.push(Math.abs(x(v.core.selection.head) - goal) - best);
        }
        return out;
      });
      assert.ok(Math.max(...columns) < 1, `extra distance ${columns}`);
      await page.close();
    });

    test('Shift+ArrowRight draws a selection', async () => {
      const { page } = await open();
      await editor(page, 'a', 'abcdef');
      await clickAt(page, 'a', 0, 1);
      await page.keyboard.press('Shift+ArrowRight');
      await page.keyboard.press('Shift+ArrowRight');
      const result = await page.evaluate(async () => {
        const v = window.views.a;
        await window.codepad.frames(2);
        const boxes = [...document.querySelectorAll('#a [data-selection] > div')];
        return { selection: v.core.selection, width: boxes[0]?.getBoundingClientRect().width ?? 0 };
      });
      assert.deepEqual(result.selection, { anchor: 1, head: 3 });
      assert.ok(result.width > 0, 'no selection drawn');
      await page.close();
    });

    test('Tab indents, keeps the focus, and the platform undo key takes it back', async () => {
      const { page } = await open();
      await editor(page, 'a', 'abc');
      await clickAt(page, 'a', 0, 0);
      await page.keyboard.press('Tab');
      assert.notEqual(await textOf(page, 'a'), 'abc');
      assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA');
      await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+z`);
      assert.equal(await textOf(page, 'a'), 'abc');
      await page.close();
    });

    test('ref typeText auto-closes and moveCaret up keeps the goal column', async () => {
      const { page } = await open();
      await editor(page, 'a', 'abcdefghij\nab\nabcdef');
      const result = await page.evaluate(() => {
        const v = window.views.a;
        v.apply(() => v.core.setSelection(20, 20));
        v.typeText('(');
        const typed = { text: v.core.text(), head: v.core.selection.head };
        v.moveCaret('up', false);
        const first = v.core.selection.head;
        v.moveCaret('up', false);
        return { typed, first, second: v.core.selection.head };
      });
      assert.deepEqual(result, {
        typed: { text: 'abcdefghij\nab\nabcdef()', head: 21 },
        first: 13,
        second: 7,
      });
      await page.close();
    });

    test('the typing ref methods do nothing under readOnly while moveCaret still moves', async () => {
      const { page } = await open();
      await editor(page, 'a', 'abc', { readOnly: true });
      const result = await page.evaluate(() => {
        const v = window.views.a;
        v.apply(() => v.core.setSelection(1, 1));
        v.typeText('x');
        v.deleteBackward();
        v.deleteForward();
        v.moveCaret('right', true);
        return { text: v.core.text(), selection: v.core.selection };
      });
      assert.deepEqual(result, { text: 'abc', selection: { anchor: 1, head: 2 } });
      await page.close();
    });

    test('colors python keywords', async () => {
      const { page, errors } = await open();
      const color = await page.evaluate(async () => {
        const { EditorView, loadCore, until } = window.codepad;
        const view = new EditorView(
          document.getElementById('a'),
          await loadCore(),
          'def greet(name):\n    return name\n',
        );
        view.setLanguage('python');
        const span = () =>
          [...document.querySelectorAll('#a [data-line="0"] span')].find(
            (s) => s.textContent === 'def',
          );
        await until(() => span());
        return getComputedStyle(span()).color;
      });
      assert.equal(color, KEYWORD);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('grammars loaded at the same time all register', async () => {
      const { page, warnings, errors } = await open();
      const loaded = await page.evaluate(async () => {
        const { ensureLanguage, loadCore } = window.codepad;
        const m = await loadCore();
        // Each grammar links into the core's one symbol table while the others are still loading.
        const ids = [
          'c',
          'css',
          'go',
          'html',
          'java',
          'javascript',
          'json',
          'python',
          'rust',
          'yaml',
        ];
        // A grammar that never registers fails the test instead of holding it.
        const stalled = new Promise((_, reject) =>
          setTimeout(() => reject(new Error('a grammar load never settled')), 30000),
        );
        const ok = await Promise.race([
          Promise.all(ids.map((id) => ensureLanguage(m, id))),
          stalled,
        ]);
        return Object.fromEntries(ids.map((id, i) => [id, ok[i]]));
      });
      assert.deepEqual(
        Object.values(loaded),
        Object.values(loaded).map(() => true),
        JSON.stringify(loaded),
      );
      assert.deepEqual(warnings, []);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test("two editors keep separate languages and one survives the other's unmount", async () => {
      const { page, errors } = await open();
      const result = await page.evaluate(async () => {
        const { EditorView, loadCore, until } = window.codepad;
        const m = await loadCore();
        // html injects javascript and javascript injects html, and both start loading at once.
        const a = new EditorView(document.getElementById('a'), m, '<script>let x = 1;</script>\n');
        const b = new EditorView(document.getElementById('b'), m, 'let x = 1;\n');
        a.setLanguage('html');
        b.setLanguage('javascript');
        const colored = (id, word) => {
          const s = [...document.querySelectorAll(`#${id} [data-line="0"] span`)].find(
            (e) => e.textContent === word,
          );
          return s ? getComputedStyle(s).color : null;
        };
        await until(() => colored('a', 'let') && colored('b', 'let'));
        a.destroy();
        b.apply(() => b.core.replace(0, 0, 'const y = 2;\n'));
        await until(() => colored('b', 'const'));
        return {
          emptied: document.getElementById('a').childElementCount,
          b: colored('b', 'const'),
        };
      });
      assert.equal(result.emptied, 0);
      assert.equal(result.b, KEYWORD);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('a destroyed view writes nothing into the editor opened after it', async () => {
      const { page, errors } = await open();
      const text = await page.evaluate(async () => {
        const { EditorView, loadCore, until } = window.codepad;
        const m = await loadCore();
        const a = new EditorView(document.getElementById('a'), m, 'first');
        await until(() => document.querySelector('#a [data-line="0"]'));
        a.destroy();
        const b = new EditorView(document.getElementById('b'), m, 'second');
        a.apply(() => a.core.replace(0, 0, 'ZZZ'));
        return b.core.text();
      });
      assert.equal(text, 'second');
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('a composition ended just before unmount reads nothing from the closed core', async () => {
      const { page, errors } = await open();
      const reads = await page.evaluate(async () => {
        const { EditorView, loadCore, until } = window.codepad;
        const m = await loadCore();
        const a = new EditorView(document.getElementById('a'), m, 'first');
        await until(() => document.querySelector('#a [data-line="0"]'));
        const ta = document.querySelector('#a textarea');
        ta.dispatchEvent(new CompositionEvent('compositionstart'));
        ta.dispatchEvent(new CompositionEvent('compositionend'));
        a.destroy();
        let count = 0;
        Object.defineProperty(a.core, 'selection', {
          get: () => {
            count++;
            return { anchor: 0, head: 0 };
          },
        });
        await new Promise((resolve) => setTimeout(resolve, 20));
        return count;
      });
      assert.equal(reads, 0);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('unmounting during a parse closes the engine and keeps no snapshot', async () => {
      const { page, errors } = await open('test');
      const result = await page.evaluate(async () => {
        const { EditorView, ensureLanguage, frames, loadCore, until } = window.codepad;
        const m = await loadCore();
        await ensureLanguage(m, 'python');
        const host = document.getElementById('a');
        const text = Array.from({ length: 20000 }, (_, i) => `def f${i}(x):\n    return x + ${i}`);
        const view = new EditorView(host, m, text.join('\n'));
        view.setLanguage('python');
        await until(() => host.querySelector('[data-line="0"]'));
        view.destroy();
        for (let i = 0; i < 120 && m._cpw_test_slots() > 0; i++) await frames(1);
        await frames(2);
        return {
          slots: m._cpw_test_slots(),
          held: m._cpw_test_held_snapshots(),
          children: host.childElementCount,
        };
      });
      assert.deepEqual(result, { slots: 0, held: 0, children: 0 });
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('destroying the only editor on an idle page frees its engine', async () => {
      const { page, errors } = await open('test');
      const result = await page.evaluate(async () => {
        const { EditorView, frames, loadCore, until } = window.codepad;
        const m = await loadCore();
        const host = document.getElementById('a');
        const view = new EditorView(host, m, 'def f():\n    pass\n');
        view.setLanguage('python');
        await until(() => host.querySelector('[data-line="0"] span'));
        await frames(10);
        view.destroy();
        await frames(30);
        return { slots: m._cpw_test_slots(), held: m._cpw_test_held_snapshots() };
      });
      assert.deepEqual(result, { slots: 0, held: 0 });
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('wrapped lines stay left of a vertical scrollbar that takes space', async () => {
      const { page, errors } = await open();
      const result = await page.evaluate(async () => {
        const { EditorView, frames, loadCore, until } = window.codepad;
        const style = document.createElement('style');
        style.textContent =
          '#a [data-scroller]::-webkit-scrollbar { width: 16px; } #a [data-scroller]::-webkit-scrollbar-thumb { background: #888; }';
        document.head.append(style);
        const host = document.getElementById('a');
        const text = Array.from({ length: 60 }, () => 'word '.repeat(80)).join('\n');
        const view = new EditorView(host, await loadCore(), text);
        view.setOptions({ softWrap: true });
        const scroller = host.querySelector('[data-scroller]');
        await until(() => host.querySelector('[data-line="0"]'));
        await frames(5);
        const edge = scroller.getBoundingClientRect().left + scroller.clientWidth;
        const lines = [...host.querySelectorAll('[data-line]')];
        return {
          bar: scroller.offsetWidth - scroller.clientWidth,
          wrapped: lines[0].getBoundingClientRect().height > view.layout.rowHeight,
          over: lines.filter((el) => el.getBoundingClientRect().right > edge + 0.5).length,
        };
      });
      assert.ok(result.bar > 0, `no scrollbar space: ${result.bar}`);
      assert.equal(result.wrapped, true);
      assert.equal(result.over, 0);
      assert.deepEqual(errors, []);
      await page.close();
    });

    // A 346 px wide editor on host c, too narrow for the lines the tests below give it.
    async function narrowEditor(page, text, options) {
      await page.evaluate(() => {
        document.getElementById('c').style.cssText = 'width:346px;height:200px';
      });
      await editor(page, 'c', text, options);
    }

    // After the page settles: the sideways scroll, the room left to scroll, and whether each line shows its first letter.
    const sidewaysOf = (page) =>
      page.evaluate(async () => {
        await window.codepad.frames(3);
        const { scroller } = window.views.c;
        const left = scroller.getBoundingClientRect().left;
        const lines = [...document.querySelectorAll('#c [data-line]')];
        return {
          x: scroller.scrollLeft,
          room: scroller.scrollWidth - scroller.clientWidth,
          starts: lines.map((el) => el.getBoundingClientRect().left >= left),
        };
      });

    for (const scrollEnabled of [true, false]) {
      test(`two short lines in place of a long one leave no sideways scroll with scrollEnabled ${scrollEnabled}`, async () => {
        const { page, errors } = await open();
        await narrowEditor(page, 'a'.repeat(88), { scrollEnabled });
        const toTheEnd = async () => {
          await page.keyboard.press('End');
          const long = await sidewaysOf(page);
          assert.ok(long.x > 300 && long.starts[0] === false, JSON.stringify(long));
        };
        await clickAt(page, 'c', 0, 1);
        await toTheEnd();
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.type('seventeen letters\nten chars.');
        assert.deepEqual(await sidewaysOf(page), { x: 0, room: 0, starts: [true, true] });
        // The same edit from the app, which reveals no caret.
        await page.evaluate(() => {
          const v = window.views.c;
          v.apply(() => v.core.setText('a'.repeat(88)));
        });
        await clickAt(page, 'c', 0, 1);
        await toTheEnd();
        await page.evaluate(() => {
          const v = window.views.c;
          v.apply(() => v.core.replace(0, 88, 'seventeen letters\nten chars.'));
        });
        assert.deepEqual(await sidewaysOf(page), { x: 0, room: 0, starts: [true, true] });
        assert.deepEqual(errors, []);
        await page.close();
      });
    }

    test('Backspace at the end of the longest line scrolls back by one letter a key, and undo shows the end again', async () => {
      const { page, errors } = await open();
      await narrowEditor(page, 'a'.repeat(88), {});
      await clickAt(page, 'c', 0, 1);
      await page.keyboard.press('End');
      const letter = await page.evaluate(() => window.views.c.charWidth);
      const start = (await sidewaysOf(page)).x;
      let before = start;
      for (let i = 0; i < 5; i++) {
        await page.keyboard.press('Backspace');
        const { x, room } = await sidewaysOf(page);
        assert.ok(Math.abs(before - x - letter) <= 1, `key ${i}: ${before} to ${x}`);
        assert.ok(room - x <= 1, `key ${i}: ${x} of ${room}`);
        before = x;
      }
      await page.keyboard.press('ControlOrMeta+z');
      assert.ok(Math.abs((await sidewaysOf(page)).x - start) <= 1);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('a font size change keeps the sideways scroll', async () => {
      const { page, errors } = await open();
      await narrowEditor(page, 'a'.repeat(88), {});
      const xs = await page.evaluate(async () => {
        const v = window.views.c;
        const xs = [];
        v.setOptions({ onScroll: (x) => xs.push(x) });
        v.scroller.scrollLeft = 200;
        await window.codepad.frames(3);
        v.setOptions({ fontSize: v.o.fontSize + 2 });
        await window.codepad.frames(3);
        return xs;
      });
      assert.deepEqual(xs, [200]);
      assert.equal((await sidewaysOf(page)).x, 200);
      assert.deepEqual(errors, []);
      await page.close();
    });

    // Scrollbars that take 15 px, as in Chrome on Windows and Linux.
    const wideScrollbars = (page) =>
      page.addStyleTag({
        content:
          '::-webkit-scrollbar { width: 15px; height: 15px; } ::-webkit-scrollbar-thumb { background: #888; }',
      });

    test('with scrollEnabled false a sideways scrollbar that takes space covers no line', async () => {
      const { page, errors } = await open();
      await wideScrollbars(page);
      await narrowEditor(page, `short\n${'a'.repeat(88)}`, { scrollEnabled: false });
      const sizes = () =>
        page.evaluate(async () => {
          await window.codepad.frames(3);
          const { root, scroller, layout } = window.views.c;
          return {
            shown: scroller.clientHeight - layout.contentHeight,
            bar: root.offsetHeight - scroller.clientHeight,
          };
        });
      assert.deepEqual(await sizes(), { shown: 0, bar: 15 });
      await clickAt(page, 'c', 1, 1);
      await page.keyboard.type('b');
      assert.equal(await page.evaluate(() => window.views.c.core.line(1).slice(0, 3)), 'aba');
      // Without a line wider than the editor the scrollbar and its room go.
      await page.evaluate(() => {
        const v = window.views.c;
        v.apply(() => v.core.setText('short\nshort'));
      });
      assert.deepEqual(await sizes(), { shown: 0, bar: 0 });
      assert.deepEqual(errors, []);
      await page.close();
    });

    // The box react-native-web gives a View, for host c.
    const VIEW =
      'display:flex;flex-direction:column;box-sizing:border-box;position:relative;flex-shrink:0;min-height:0;min-width:0;width:346px;';

    test('an app that gives the editor its reported height can click the last line over a sideways scrollbar', async () => {
      const { page, errors } = await open();
      await wideScrollbars(page);
      const long = 'a'.repeat(88);
      for (const text of [long, `one\n${long}`]) {
        const at = await page.evaluate(
          async ([css, text]) => {
            const { EditorView, frames, loadCore } = window.codepad;
            const host = document.getElementById('c');
            host.style.cssText = `${css}height:120px`;
            const v = new EditorView(host, await loadCore(), text);
            window.views = { c: v };
            window.heights = [];
            v.setOptions({
              scrollEnabled: false,
              onContentSize: (_w, h) => {
                window.heights.push(h);
                host.style.height = `${Math.ceil(h)}px`;
              },
            });
            await frames(10);
            const r = [...host.querySelectorAll('[data-line]')].at(-1).getBoundingClientRect();
            return { x: r.left + 40, y: r.top + r.height / 2 };
          },
          [VIEW, text],
        );
        await page.mouse.click(at.x, at.y);
        const out = await page.evaluate(async () => {
          const v = window.views.c;
          const { frames } = window.codepad;
          const host = document.getElementById('c');
          await frames(3);
          const wide = { focused: v.focused, height: host.offsetHeight - v.layout.contentHeight };
          v.apply(() => v.core.setText('one\ntwo'));
          await frames(20);
          const short = host.offsetHeight - v.layout.contentHeight;
          v.destroy();
          return { ...wide, short, reports: window.heights.length };
        });
        assert.deepEqual(
          out,
          { focused: true, height: 15, short: 0, reports: 2 },
          text.slice(0, 5),
        );
      }
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('an app that gives the editor its reported height sees all of a line only slightly too wide', async () => {
      const { page, errors } = await open();
      await wideScrollbars(page);
      const out = await page.evaluate(async (css) => {
        const { EditorView, frames, loadCore } = window.codepad;
        const core = await loadCore();
        const covered = [];
        let wide = 0;
        for (let letters = 30; letters < 48; letters++) {
          const host = document.createElement('div');
          host.style.cssText = `${css}height:40px`;
          document.body.prepend(host);
          const v = new EditorView(host, core, `bb\n${'a'.repeat(letters)}`);
          v.setOptions({
            scrollEnabled: false,
            onContentSize: (_w, h) => {
              host.style.height = `${Math.ceil(h)}px`;
            },
          });
          await frames(6);
          if (v.scroller.clientHeight !== v.layout.contentHeight) covered.push(letters);
          if (v.layout.maxScrollX > 0) wide++;
          v.destroy();
          host.remove();
        }
        return { covered, some: wide > 0 && wide < 18 };
      }, VIEW);
      assert.deepEqual(out, { covered: [], some: true });
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('a wide placeholder or a caret at the edge brings no sideways scrollbar', async () => {
      const { page, errors } = await open();
      await wideScrollbars(page);
      const out = await page.evaluate(async (css) => {
        const { EditorView, frames, loadCore } = window.codepad;
        const core = await loadCore();
        const out = {};
        const cases = {
          placeholder: ['', { placeholder: 'p'.repeat(60) }],
          caret: ['a'.repeat(40), { textPadding: 0, lineNumbers: false }],
        };
        for (const scrollEnabled of [true, false]) {
          for (const [name, [text, options]] of Object.entries(cases)) {
            const host = document.createElement('div');
            host.style.cssText = `${css}height:120px`;
            document.body.prepend(host);
            const v = new EditorView(host, core, text);
            v.setOptions({ scrollEnabled, ...options });
            await frames(3);
            // The line fills the editor to its last pixel.
            if (name === 'caret') host.style.width = `${Math.ceil(v.charWidth * 40)}px`;
            v.focus();
            v.apply(() => v.core.setSelection(text.length, text.length));
            await frames(5);
            const s = v.scroller;
            const caret = v.caretEl.getBoundingClientRect();
            out[`${name}, scrollEnabled ${scrollEnabled}`] = [
              s.offsetHeight - s.clientHeight,
              s.scrollWidth - s.clientWidth,
              caret.width > 0 && caret.right <= host.getBoundingClientRect().right,
            ];
            v.destroy();
            host.remove();
          }
        }
        return out;
      }, VIEW);
      const clean = [0, 0, true];
      assert.deepEqual(out, {
        'placeholder, scrollEnabled true': clean,
        'caret, scrollEnabled true': clean,
        'placeholder, scrollEnabled false': clean,
        'caret, scrollEnabled false': clean,
      });
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('an editor that gets narrower with room for its lines shows no scrollbar in any frame', async () => {
      const { page, errors } = await open();
      await wideScrollbars(page);
      const out = await page.evaluate(async () => {
        const { EditorView, frames, loadCore } = window.codepad;
        const core = await loadCore();
        const painted = () =>
          new Promise((r) =>
            requestAnimationFrame(() => {
              const c = new MessageChannel();
              c.port1.onmessage = r;
              c.port2.postMessage(0);
            }),
          );
        const extras = {
          'the caret line': () => {},
          'a line background': (v) =>
            v.setDecorations([{ kind: 'lineBackground', line: 1, color: 'red' }], -1),
          'a touch handle': (v) => {
            v.focus();
            v.touchMode = true;
            v.showInsertion();
          },
        };
        const out = {};
        for (const [name, add] of Object.entries(extras)) {
          const host = document.createElement('div');
          host.style.width = '500px';
          const below = document.createElement('div');
          below.textContent = 'below';
          document.body.append(host, below);
          const v = new EditorView(host, core, 'short\nlines\nonly');
          v.setOptions({ scrollEnabled: false });
          add(v);
          await frames(4);
          const top = below.getBoundingClientRect().top;
          await painted();
          host.style.width = '460px';
          const seen = [];
          for (let i = 0; i < 3; i++) {
            await painted();
            const s = v.scroller;
            seen.push(below.getBoundingClientRect().top - top, s.offsetHeight - s.clientHeight);
          }
          const wide = (query) => host.querySelector(query)?.offsetWidth ?? 0;
          const background = wide('[data-line-background]');
          out[name] = [
            seen.join(),
            wide('[data-active-line]'),
            background && background + v.layout.textAreaLeft,
            wide('[data-handle="insertion"]'),
          ];
          v.destroy();
          host.remove();
          below.remove();
        }
        return out;
      });
      const still = '0,0,0,0,0,0';
      assert.deepEqual(out, {
        'the caret line': [still, 460, 0, 0],
        'a line background': [still, 460, 460, 0],
        'a touch handle': [still, 460, 0, 44],
      });
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('a height limit on the host keeps the sideways scrollbar in view with scrolling off', async () => {
      const { page, errors } = await open();
      await wideScrollbars(page);
      const text = ['a'.repeat(88), ...Array.from({ length: 9 }, () => 'b')].join('\n');
      await editor(page, 'c', text, { scrollEnabled: false });
      const out = await page.evaluate(
        async ([css]) => {
          const v = window.views.c;
          document.getElementById('c').style.cssText = `${css}max-height:100px`;
          await window.codepad.frames(4);
          const s = v.scroller;
          return [
            v.root.offsetHeight,
            s.getBoundingClientRect().bottom - v.root.getBoundingClientRect().bottom,
            s.offsetHeight - s.clientHeight,
          ];
        },
        [VIEW],
      );
      assert.deepEqual(out, [100, 0, 15]);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('a line height set while the editor is hidden keeps the width of a longer line out of view', async () => {
      const { page, errors } = await open();
      const text = ['a'.repeat(88), ...Array.from({ length: 99 }, () => 'b'.repeat(60))].join('\n');
      await narrowEditor(page, text, {});
      const [before, after, wanted] = await page.evaluate(async () => {
        const v = window.views.c;
        const { frames } = window.codepad;
        const host = document.getElementById('c');
        v.scroller.scrollTop = 60 * v.rowHeight;
        await frames(3);
        const before = v.layout.contentWidth;
        host.style.display = 'none';
        await frames(3);
        v.setOptions({ lineHeight: 2 });
        await frames(3);
        host.style.display = '';
        await frames(5);
        const after = [v.layout.contentWidth, v.baseline];
        v.measureFont();
        return [before, after, v.baseline];
      });
      assert.deepEqual(after, [before, wanted]);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('a line height change keeps the sideways scroll and the width of a longer line out of view', async () => {
      const { page, errors } = await open();
      const text = ['a'.repeat(88), ...Array.from({ length: 99 }, () => 'b'.repeat(60))].join('\n');
      await narrowEditor(page, text, {});
      const [before, after] = await page.evaluate(async () => {
        const v = window.views.c;
        const { frames } = window.codepad;
        v.scroller.scrollTop = 60 * v.rowHeight;
        v.scroller.scrollLeft = 300;
        await frames(3);
        const read = () => [
          v.scroller.scrollLeft,
          v.layout.contentWidth,
          v.layout.contentHeight / v.rowHeight,
          document.querySelector('#c [data-line="60"]').offsetHeight / v.rowHeight,
        ];
        const before = read();
        v.setOptions({ lineHeight: 2 });
        await frames(3);
        v.scroller.scrollTop = 60 * v.rowHeight;
        await frames(3);
        return [before, read()];
      });
      assert.equal(before[0], 300);
      assert.deepEqual(after, before);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('an edit of several lines and a new theme keep the width of a longer line scrolled out of view', async () => {
      const { page, errors } = await open();
      const text = ['a'.repeat(88), ...Array.from({ length: 99 }, () => 'b'.repeat(60))].join('\n');
      await narrowEditor(page, text, {});
      const [before, edited, themed] = await page.evaluate(async () => {
        const v = window.views.c;
        const { frames, githubLight } = window.codepad;
        v.scroller.scrollTop = 1000;
        v.scroller.scrollLeft = 1000;
        await frames(3);
        const read = () => [v.scroller.scrollLeft, v.scroller.scrollWidth];
        const before = read();
        const at = v.core.lineStart(v.visibleLines().first + 1);
        v.apply(() => {
          v.core.setSelection(at, at + 100);
          v.core.tab();
        });
        await frames(3);
        const edited = read();
        v.setOptions({ theme: { ...githubLight } });
        await frames(3);
        return [before, edited, read()];
      });
      assert.ok(before[0] > 300, String(before));
      assert.deepEqual(edited, before);
      assert.deepEqual(themed, before);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('a letter typed and undone, then parsed before the next frame, keeps the width of its line', async () => {
      const { page, errors } = await open();
      await narrowEditor(page, `x = "${'a'.repeat(80)}"`, {});
      const [before, after] = await page.evaluate(async () => {
        const v = window.views.c;
        const { frames, until } = window.codepad;
        v.setLanguage('python');
        await until(() => v.core.snapshot !== 0);
        v.scroller.scrollLeft = 200;
        await frames(3);
        const read = () => [v.scroller.scrollLeft, v.scroller.scrollWidth];
        const before = read();
        // Right after a frame, whose engine task then parses both edits before the next one.
        v.setOptions({});
        await frames(1);
        v.apply(() => v.core.typeText('b'));
        v.apply(() => v.core.undo());
        await frames(5);
        return [before, read()];
      });
      assert.equal(before[0], 200);
      assert.deepEqual(after, before);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('the longest line edited while the editor is hidden still scrolls sideways once it shows', async () => {
      const { page, errors } = await open();
      await narrowEditor(page, 'a'.repeat(88), {});
      const [before, after] = await page.evaluate(async () => {
        const v = window.views.c;
        const { frames } = window.codepad;
        const host = document.getElementById('c');
        const read = () => [v.layout.scrollX, v.layout.contentWidth];
        v.scroller.scrollLeft = 200;
        await frames(3);
        const before = read();
        host.style.display = 'none';
        await frames(3);
        v.apply(() => v.core.replace(0, 1, 'b'));
        await frames(3);
        host.style.display = '';
        await frames(5);
        v.scroller.scrollLeft = 200;
        await frames(3);
        return [before, read()];
      });
      assert.equal(before[0], 200);
      assert.deepEqual(after, before);
      assert.deepEqual(errors, []);
      await page.close();
    });

    for (const scrollEnabled of [true, false]) {
      test(`the caret stays in view after an edit that makes the longest line much shorter with scrollEnabled ${scrollEnabled}`, async () => {
        const { page, errors } = await open();
        await narrowEditor(page, 'const message = "hello there, how are you";', { scrollEnabled });
        // The sideways scroll once the page settles, after checking that the caret shows.
        const settled = async (step) => {
          const out = await page.evaluate(async () => {
            await window.codepad.frames(5);
            const v = window.views.c;
            const caret = v.caretRect(v.core.selection.head);
            return { x: v.scroller.scrollLeft, caret: caret?.x, view: v.scroller.clientWidth };
          });
          assert.ok(out.caret >= 0 && out.caret <= out.view, `${step}: ${JSON.stringify(out)}`);
          return out.x;
        };
        const select = (anchor, head) =>
          page.evaluate(
            ([anchor, head]) => {
              const v = window.views.c;
              v.focus();
              v.apply(() => v.core.setSelection(anchor, head));
              v.revealSelection();
            },
            [anchor, head],
          );
        await select(43, 43);
        const start = await settled('the end of the line');
        await page.keyboard.insertText(' // a comment pasted from somewhere else, long');
        assert.ok((await settled('paste')) > start + 300);
        await page.keyboard.press('ControlOrMeta+z');
        assert.equal(await settled('undo'), start);
        await page.evaluate(() => {
          const v = window.views.c;
          v.apply(() => v.core.setText('a'.repeat(88)));
        });
        await select(44, 88);
        await settled('the tail selected');
        await page.keyboard.press('Backspace');
        await settled('the tail deleted');
        await page.keyboard.type(` = ${'b'.repeat(45)}`);
        await settled('a long last word');
        await page.keyboard.press(
          process.platform === 'darwin' ? 'Alt+Backspace' : 'Control+Backspace',
        );
        await settled('the last word deleted');
        assert.deepEqual(errors, []);
        await page.close();
      });
    }

    test('a font that loads on the page measures the lines in view again and keeps the sideways scroll', async () => {
      const { page, errors } = await open();
      const text = ['a'.repeat(88), ...Array.from({ length: 99 }, () => 'b'.repeat(60))].join('\n');
      await narrowEditor(page, text, {});
      const [before, after, wider] = await page.evaluate(async () => {
        const v = window.views.c;
        const { frames } = window.codepad;
        v.scroller.scrollTop = 1000;
        v.scroller.scrollLeft = 300;
        await frames(3);
        const read = () => [v.scroller.scrollLeft, v.layout.contentWidth];
        const loaded = async () => {
          document.fonts.dispatchEvent(new Event('loadingdone'));
          await frames(5);
          return read();
        };
        const before = read();
        const after = await loaded();
        // Letters that take more room, in a font whose digits keep theirs.
        const style = document.createElement('style');
        style.textContent = '#c [data-line] { letter-spacing: 20px }';
        document.head.append(style);
        return [before, after, await loaded()];
      });
      assert.equal(before[0], 300);
      assert.deepEqual(after, before);
      assert.equal(wider[0], 300);
      assert.ok(wider[1] > before[1] + 300, String(wider));
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('a font that loads while the editor is hidden keeps the width of a line out of view', async () => {
      const { page, errors } = await open();
      const text = ['a'.repeat(88), ...Array.from({ length: 99 }, () => 'b'.repeat(60))].join('\n');
      await narrowEditor(page, text, {});
      const [before, after] = await page.evaluate(async () => {
        const v = window.views.c;
        const { frames } = window.codepad;
        const host = document.getElementById('c');
        v.scroller.scrollTop = 1000;
        await frames(3);
        const read = () => [v.layout.contentWidth, v.charWidth, v.baseline];
        const before = read();
        host.style.display = 'none';
        await frames(3);
        document.fonts.dispatchEvent(new Event('loadingdone'));
        await frames(3);
        host.style.display = '';
        await frames(5);
        return [before, read()];
      });
      assert.deepEqual(after, before);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('an editor first drawn while it is hidden scrolls sideways once it shows', async () => {
      const { page, errors } = await open();
      await narrowEditor(page, 'a'.repeat(88), {});
      const [shown, late] = await page.evaluate(async () => {
        const { EditorView, frames, loadCore, until } = window.codepad;
        const host = document.createElement('div');
        host.style.cssText = 'width:346px;height:200px;display:none';
        document.body.append(host);
        const late = new EditorView(host, await loadCore(), 'a'.repeat(88));
        await until(() => late.drawn);
        host.style.display = '';
        await frames(5);
        const read = (v) => [v.layout.maxScrollX, v.charWidth, v.baseline];
        return [read(window.views.c), read(late)];
      });
      assert.ok(shown[0] > 300, String(shown));
      assert.deepEqual(late, shown);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('an editor hidden and shown under a scale animation keeps its sideways scroll and its font sizes', async () => {
      const { page, errors } = await open();
      const text = ['a'.repeat(88), ...Array.from({ length: 99 }, () => 'b'.repeat(60))].join('\n');
      await narrowEditor(page, text, { lineNumbers: true });
      const [before, after] = await page.evaluate(async () => {
        const v = window.views.c;
        const { frames } = window.codepad;
        const host = document.getElementById('c');
        v.scroller.scrollTop = 1000;
        v.scroller.scrollLeft = 300;
        await frames(3);
        const read = () => [
          v.scroller.scrollLeft,
          v.layout.contentWidth,
          v.layout.gutterWidth,
          v.charWidth,
          v.baseline,
        ];
        const before = read();
        host.style.display = 'none';
        await frames(3);
        host.style.display = '';
        const scale = host.animate([{ transform: 'scale(0.95)' }, { transform: 'scale(1)' }], 150);
        await scale.finished;
        await frames(3);
        return [before, read()];
      });
      assert.equal(before[0], 300);
      assert.deepEqual(after, before);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('an editor hidden at any point before it shows ends with the sizes of one that never was', async () => {
      const { page, errors } = await open();
      const [want, got] = await page.evaluate(async () => {
        const { EditorView, frames, loadCore } = window.codepad;
        const core = await loadCore();
        const make = (display, fontSize) => {
          const host = document.createElement('div');
          host.style.cssText = `width:346px;height:200px;display:${display}`;
          document.body.append(host);
          const view = new EditorView(host, core, 'a'.repeat(88));
          view.setOptions({ fontSize });
          return { view, host };
        };
        const settled = async ({ view, host }) => {
          host.style.display = 'block';
          await frames(5);
          return [view.charWidth, view.baseline, view.layout.contentWidth];
        };
        const want = await settled(make('block', 22));
        const got = {};
        const resized = make('block', 14);
        await frames(4);
        resized.host.style.display = 'none';
        resized.view.setOptions({ fontSize: 22 });
        got['font size set while hidden, shown in the same task'] = await settled(resized);
        const late = make('none', 22);
        await document.fonts.ready;
        await 0;
        got['built hidden, shown before the first frame'] = await settled(late);
        const hidden = make('block', 22);
        hidden.host.style.display = 'none';
        await frames(4);
        got['built in view, hidden for the first draw'] = await settled(hidden);
        return [want, got];
      });
      assert.ok(want[2] > 1000, String(want));
      assert.deepEqual(got, Object.fromEntries(Object.keys(got).map((name) => [name, want])));
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('an editor edited while it is hidden does not make every frame wait for the parser', async () => {
      const { page, errors } = await open();
      await narrowEditor(page, 'x = "abc"\ny = 1\n', {});
      const [edited, hidden] = await page.evaluate(async () => {
        const v = window.views.c;
        const { frames, until } = window.codepad;
        v.setLanguage('python');
        await until(() => v.core.snapshot !== 0);
        await frames(3);
        document.getElementById('c').style.display = 'none';
        await frames(3);
        v.apply(() => v.core.replace(0, 9, 'def f():\n  return "z"'));
        const edited = v.urgent;
        await frames(3);
        return [edited, v.urgent];
      });
      assert.deepEqual([edited, hidden], [true, false]);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('an editor that does not scroll reports no vertical scroll when the page scrolls', async () => {
      const { page, errors } = await open();
      const ys = await page.evaluate(async () => {
        const { EditorView, frames, loadCore, until } = window.codepad;
        const host = document.getElementById('c');
        const text = Array.from({ length: 300 }, (_, i) => `line ${i}`).join('\n');
        const ys = [];
        const view = new EditorView(host, await loadCore(), text);
        view.setOptions({ scrollEnabled: false, onScroll: (_x, y) => ys.push(y) });
        await until(() => host.querySelector('[data-line="0"]'));
        window.scrollTo(0, 2000);
        await frames(5);
        return ys;
      });
      assert.ok(
        ys.every((y) => y === 0),
        String(ys),
      );
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('a highlighted span after an emoji holds whole characters', async () => {
      const { page, errors } = await open();
      const texts = await page.evaluate(async () => {
        const { EditorView, loadCore, until } = window.codepad;
        const view = new EditorView(
          document.getElementById('a'),
          await loadCore(),
          'const s = "\u{1F600}"; let t = 1;',
        );
        view.setLanguage('javascript');
        const spans = () => [...document.querySelectorAll('#a [data-line="0"] span')];
        await until(() => spans().some((s) => s.textContent === 'let'));
        return spans().map((s) => s.textContent);
      });
      assert.ok(texts.includes('"\u{1F600}"'), JSON.stringify(texts));
      assert.ok(texts.includes('let'), JSON.stringify(texts));
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('wrapped lines of every length stack without overlapping', async () => {
      const { page, errors } = await open();
      const count = await page.evaluate(async () => {
        const { EditorView, frames, loadCore, overlaps, until } = window.codepad;
        const host = document.getElementById('a');
        const text = Array.from({ length: 12 }, (_, i) => 'word '.repeat(10 + i * 7)).join('\n');
        const view = new EditorView(host, await loadCore(), text);
        view.setOptions({ softWrap: true });
        await until(() => host.querySelector('[data-line="0"]'));
        await frames(5);
        return overlaps('a');
      });
      assert.equal(count, 0);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('a theme that makes keywords bold measures wrapped lines again', async () => {
      const { page, errors } = await open();
      const result = await page.evaluate(async () => {
        const { EditorView, frames, githubLight, loadCore, overlaps, until } = window.codepad;
        const host = document.getElementById('a');
        const text = `x = a ${'and not b '.repeat(150)}\ny = 1\n`;
        const view = new EditorView(host, await loadCore(), text);
        view.setOptions({ softWrap: true, fontFamily: 'Arial' });
        view.setLanguage('python');
        await until(() => host.querySelector('[data-line="0"] span'));
        await frames(3);
        const bold = { ...githubLight, tokens: { ...githubLight.tokens } };
        for (const name of Object.keys(bold.tokens)) {
          if (name.startsWith('keyword')) bold.tokens[name] = { color: '#cf222e', bold: true };
        }
        view.setOptions({ theme: bold });
        await frames(5);
        return { lines: host.querySelectorAll('[data-line]').length, overlaps: overlaps('a') };
      });
      assert.ok(result.lines >= 2, `only ${result.lines} line drawn, nothing to overlap`);
      assert.equal(result.overlaps, 0);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('revealSelection shows the caret on a later row of a wrapped line', async () => {
      const { page, errors } = await open();
      const y = await page.evaluate(async () => {
        const { EditorView, frames, loadCore, until } = window.codepad;
        const host = document.getElementById('a');
        const text = `${'word '.repeat(600)}\nend`;
        const view = new EditorView(host, await loadCore(), text);
        view.setOptions({ softWrap: true });
        await until(() => host.querySelector('[data-line="0"]'));
        await frames(3);
        const head = view.core.lineEnd(0);
        view.apply(() => view.core.setSelection(head, head));
        view.revealSelection();
        await frames(5);
        return view.caretRect(head)?.y ?? null;
      });
      assert.ok(y !== null && y >= 0 && y < 300, `caret y ${y}`);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('turning scrolling back on gives the editor its host height again', async () => {
      const { page, errors } = await open();
      const result = await page.evaluate(async () => {
        const { EditorView, frames, loadCore, until } = window.codepad;
        const host = document.getElementById('a');
        const text = Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n');
        const view = new EditorView(host, await loadCore(), text);
        view.setOptions({ scrollEnabled: false });
        await until(() => host.firstElementChild.getBoundingClientRect().height > 300);
        view.setOptions({ scrollEnabled: true });
        await frames(5);
        const scroller = host.querySelector('[data-scroller]');
        return {
          height: host.firstElementChild.getBoundingClientRect().height,
          overflowY: getComputedStyle(scroller).overflowY,
        };
      });
      assert.deepEqual(result, { height: 300, overflowY: 'auto' });
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('caret x grows across an emoji and Arabic', async () => {
      const { page, errors } = await open();
      const result = await page.evaluate(async () => {
        const { EditorView, loadCore, until } = window.codepad;
        const view = new EditorView(
          document.getElementById('a'),
          await loadCore(),
          'a\u{1F600}ب c',
        );
        await until(() => document.querySelector('#a [data-line="0"]'));
        const xs = [0, 1, 3, 4, 5, 6].map((offset) => view.caretRect(offset)?.x ?? null);
        const nodes = [...document.querySelectorAll('#a [data-line="0"] span, #a [data-line="0"]')];
        const split = nodes.some((n) =>
          [...n.childNodes].some(
            (c) => c.nodeType === 3 && /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(c.data),
          ),
        );
        return { xs, split };
      });
      assert.ok(
        result.xs.every((x) => typeof x === 'number'),
        String(result.xs),
      );
      for (let i = 1; i < result.xs.length; i++)
        assert.ok(result.xs[i] > result.xs[i - 1], String(result.xs));
      assert.equal(result.split, false);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('content height without scrolling', async () => {
      const { page, errors } = await open();
      // Scrollbars that take space, as on Windows, Linux and Safari with a mouse: the page's narrows the editor once it grows.
      await page.addStyleTag({
        content:
          '::-webkit-scrollbar { width: 16px; height: 16px; } ::-webkit-scrollbar-thumb { background: #888; }',
      });
      const result = await page.evaluate(async () => {
        const { EditorView, loadCore, until } = window.codepad;
        const host = document.getElementById('c');
        const text = Array.from({ length: 300 }, (_, i) => `line ${i}`).join('\n');
        const sizes = [];
        const view = new EditorView(host, await loadCore(), text);
        view.setOptions({ scrollEnabled: false, onContentSize: (_w, h) => sizes.push(h) });
        await until(() => sizes.length > 0);
        const first = sizes[sizes.length - 1];
        const content = view.layout.contentHeight;
        const tall = host.getBoundingClientRect().height;
        const scroller = host.querySelector('[data-scroller]');
        const inner = scroller.scrollHeight - scroller.clientHeight;
        view.apply(() => view.core.replace(0, 0, 'new\n'));
        await until(() => sizes[sizes.length - 1] !== first);
        return {
          first,
          content,
          tall,
          inner,
          next: sizes[sizes.length - 1],
          row: view.layout.rowHeight,
        };
      });
      assert.equal(result.first, result.content);
      assert.equal(result.tall, result.first);
      assert.equal(result.inner, 0);
      assert.equal(result.next, result.first + result.row);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('a missing grammar draws plain text', async () => {
      const { page, warnings, errors } = await open('missing');
      const warned = page.waitForEvent('console', (m) => /python\.wasm/.test(m.text()));
      await page.evaluate(async () => {
        const { EditorView, loadCore, until } = window.codepad;
        const view = new EditorView(
          document.getElementById('a'),
          await loadCore(),
          'def f():\n    pass\n',
        );
        view.setLanguage('python');
        await until(() => document.querySelector('#a [data-line="0"]')?.textContent === 'def f():');
      });
      await warned;
      const result = await page.evaluate(async () => {
        await window.codepad.frames(2);
        return document.querySelectorAll('#a [data-line] span').length;
      });
      assert.equal(result, 0);
      assert.equal(warnings.length, 1, String(warnings));
      assert.match(warnings[0], /\/build\/web-e2e\/missing\/codepad\/python\.wasm/);
      assert.deepEqual(errors, []);
      await page.close();
    });

    // The color of "func" in a Go fence, a language no injection query names, so only the fence loads it.
    async function fenceKeywordColor(page, hosts) {
      return page.evaluate(async (ids) => {
        const { EditorView, loadCore, until } = window.codepad;
        const m = await loadCore();
        const text = '# Title\n```go\nfunc f() {}\n```\n';
        const def = (id) =>
          [...document.querySelectorAll(`#${id} [data-line="2"] span`)].find(
            (s) => s.textContent === 'func',
          );
        const colors = [];
        for (const id of ids) {
          new EditorView(document.getElementById(id), m, text).setLanguage('markdown');
          await until(() => def(id) && getComputedStyle(def(id)).color !== 'rgb(31, 35, 40)');
          colors.push(getComputedStyle(def(id)).color);
        }
        return colors;
      }, hosts);
    }

    test('a markdown fence colors go, which no injection query names', async () => {
      const { page, errors } = await open();
      assert.deepEqual(await fenceKeywordColor(page, ['a']), [KEYWORD]);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('a second markdown editor colors the same fence', async () => {
      const { page, errors } = await open();
      assert.deepEqual(await fenceKeywordColor(page, ['a', 'b']), [KEYWORD, KEYWORD]);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('a fence naming a language that is not installed draws plain and refreshes nothing', async () => {
      const { page, errors } = await open();
      const refreshes = await page.evaluate(async () => {
        const { EditorView, frames, loadCore, until } = window.codepad;
        const view = new EditorView(
          document.getElementById('a'),
          await loadCore(),
          '```zig\nconst x = 1;\n```\n',
        );
        let count = 0;
        const refresh = view.core.refreshInjections.bind(view.core);
        view.core.refreshInjections = () => {
          count++;
          refresh();
        };
        view.setLanguage('markdown');
        await until(() => view.core.snapshotCount > 0);
        await frames(10);
        return count;
      });
      assert.equal(refreshes, 0);
      assert.deepEqual(errors, []);
      await page.close();
    });
  });
}

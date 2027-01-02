// Suggestions in Chromium and WebKit with real keys, for an app that draws the list itself. Built as render.e2e.mjs needs.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { chromium, webkit } from 'playwright';
import { copyAssets, serve } from './harness/serve.mjs';

let server;
let base;

before(async () => {
  ({ server, base } = await serve('build/web-e2e-completion', copyAssets));
});

after(() => server.close());

for (const engine of [chromium, webkit]) {
  describe(engine.name(), () => {
    let browser;
    before(async () => {
      browser = await engine.launch();
    });
    after(() => browser.close());

    // A focused JavaScript editor on #a with its caret at the end of text, or at an offset. provider is the source of a function.
    async function open(
      text,
      { provider, language = 'javascript', at = text.length, platform, ...options } = {},
    ) {
      const page = await browser.newPage();
      page.setDefaultTimeout(10000);
      if (platform)
        await page.addInitScript((platform) => {
          Object.defineProperty(navigator, 'platform', { get: () => platform });
        }, platform);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(
        `${base}/tests/web/harness/index.html?assets=/build/web-e2e-completion/codepad/`,
      );
      await page.waitForFunction(() => window.ready === true);
      await page.evaluate(
        async ([text, language, at, options, provider]) => {
          const { EditorView, complete, frames, loadCore, until } = window.codepad;
          const view = new EditorView(document.getElementById('a'), await loadCore(), text);
          window.view = view;
          if (options.off) {
            window.app = { events: [], asked: [] };
            view.setOptions({ onCompletions: (list) => window.app.events.push(list) });
          } else {
            // biome-ignore lint/security/noGlobalEval: the provider of a test runs in the page.
            const source = provider && eval(`(${provider})`);
            const own = { display: 'none', ...options, ...(source && { provider: source }) };
            window.app = complete(view, own);
          }
          if (language) {
            view.setLanguage(language);
            await until(() => view.languageReady);
          }
          await until(() => document.querySelector('#a [data-line="0"]'));
          view.focus();
          view.apply(() => view.core.setSelection(at, at));
          view.revealSelection();
          await frames(3);
        },
        [text, language, at, options, provider?.toString()],
      );
      return { page, errors };
    }

    const textOf = (page) => page.evaluate(() => window.view.core.text());
    // The list as the app has it now, null while closed.
    const listOf = (page) =>
      page.evaluate(() => {
        const last = window.app.events.at(-1);
        return last ? { ...last, items: last.items.map((item) => item.label) } : null;
      });
    // Waits until the app has an open list, and until its keys accept.
    async function opened(page) {
      await page.waitForFunction(() => window.app.events.at(-1)?.items.length > 0);
      await page.waitForTimeout(100);
      return listOf(page);
    }
    const closed = (page) => page.waitForFunction(() => window.app.events.at(-1) === null);
    const settled = (page) => page.evaluate(() => window.codepad.frames(6));

    test('typing two letters lists the words, ArrowDown and Enter accept one, and one undo gives the letters back', async () => {
      const { page, errors } = await open('let counter = 1\n');
      await page.keyboard.type('co');
      const first = await opened(page);
      assert.deepEqual(first.items.slice(0, 2), ['counter', 'const']);
      assert.deepEqual([first.selected, first.range], [0, { start: 16, end: 18 }]);
      await page.keyboard.type('n');
      const next = await opened(page);
      assert.equal(next.items[0], 'const');
      await page.keyboard.press('ArrowDown');
      await page.waitForFunction(() => window.app.events.at(-1).selected === 1);
      const { items } = await listOf(page);
      await page.keyboard.press('Enter');
      await closed(page);
      assert.equal(await textOf(page), `let counter = 1\n${items[1]}`);
      await page.keyboard.press('ControlOrMeta+z');
      assert.equal(await textOf(page), 'let counter = 1\ncon');
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('Enter on a word typed in full makes a new line', async () => {
      const { page } = await open('constant ');
      await page.keyboard.type('const');
      assert.equal((await opened(page)).items[0], 'const');
      await page.keyboard.press('Enter');
      await closed(page);
      assert.equal(await textOf(page), 'constant const\n');
      await page.close();
    });

    test('Escape closes the list until the next word, stays inside the editor, and Tab indents again', async () => {
      const { page } = await open('');
      await page.evaluate(() => {
        window.outside = [];
        // The dialog of react-native-web closes when Escape comes up.
        for (const type of ['keydown', 'keyup'])
          document.addEventListener(type, (e) => {
            if (e.key === 'Escape') window.outside.push(type);
          });
      });
      await page.keyboard.type('co');
      await opened(page);
      await page.keyboard.press('Escape');
      await closed(page);
      await page.keyboard.type('n');
      await settled(page);
      assert.equal(await listOf(page), null);
      await page.keyboard.press('Tab');
      assert.equal(await textOf(page), 'con    ');
      assert.deepEqual(await page.evaluate(() => window.outside), []);
      await page.keyboard.press('Escape');
      assert.deepEqual(await page.evaluate(() => window.outside), ['keydown', 'keyup']);
      await page.keyboard.type('le');
      await opened(page);
      await page.keyboard.press('Tab');
      assert.equal(await textOf(page), 'con    let');
      await page.close();
    });

    test('a paste, a drop, a cut and an undo open nothing', async () => {
      const { page } = await open('counter ');
      const put = (type) =>
        page.evaluate((type) => {
          const ta = document.querySelector('#a textarea');
          ta.dispatchEvent(new InputEvent('beforeinput', { inputType: type, bubbles: true }));
          ta.setRangeText('co', ta.selectionStart, ta.selectionEnd, 'end');
          ta.dispatchEvent(new InputEvent('input', { inputType: type, bubbles: true }));
        }, type);
      for (const type of ['insertFromPaste', 'insertFromDrop', '']) {
        await put(type);
        await settled(page);
        assert.equal(await textOf(page), 'counter co');
        assert.deepEqual(await page.evaluate(() => window.app.events), [], type);
        await page.keyboard.press('ControlOrMeta+z');
        await settled(page);
        assert.equal(await textOf(page), 'counter ');
        assert.deepEqual(await page.evaluate(() => window.app.events), [], `undo of ${type}`);
      }
      // The same edit as typed text does open it.
      await put('insertText');
      await page.waitForFunction(() => window.app.events.at(-1)?.items.length > 0);
      await page.close();
    });

    test('a slow answer is filtered by the letters typed since, under the words already there', async () => {
      const { page } = await open('', {
        provider: () =>
          new Promise((resolve) =>
            setTimeout(
              () =>
                resolve([
                  { label: 'connect', detail: 'net' },
                  { label: 'copy' },
                  { label: 'cookie' },
                ]),
              300,
            ),
          ),
      });
      await page.keyboard.type('co');
      const own = await opened(page);
      assert.ok(own.loading);
      await page.waitForFunction(() => window.app.asked.length === 1);
      await page.keyboard.type('nn');
      await page.waitForFunction(() => window.app.events.at(-1)?.loading === false);
      const { last, asked } = await page.evaluate(() => ({
        last: window.app.events.at(-1),
        asked: window.app.asked.map(({ word, textBefore, language, inside, reason, signal }) => [
          word,
          textBefore,
          language,
          inside,
          reason,
          signal.aborted,
        ]),
      }));
      // Below the words on screen, without the two that no longer match.
      assert.equal(last.items[0].label, 'continue');
      assert.deepEqual(last.items.at(-1), { label: 'connect', detail: 'net' });
      assert.equal(last.items.filter((item) => item.label.startsWith('co')).length, 2);
      assert.deepEqual(asked, [['co', 'co', 'javascript', 'code', 'typing', false]]);
      await page.close();
    });

    test('a trigger character asks at once and lists only what the provider has', async () => {
      const { page } = await open('const user = 1\nuser', {
        triggerCharacters: ['.'],
        provider: () => [{ label: 'name', kind: 'property' }, { label: 'age' }],
      });
      await page.keyboard.type('.');
      assert.deepEqual((await opened(page)).items, ['age', 'name']);
      await page.keyboard.type('n');
      await page.waitForFunction(() => window.app.events.at(-1)?.items.length === 1);
      await page.waitForTimeout(100);
      await page.keyboard.press('Tab');
      await closed(page);
      assert.equal(await textOf(page), 'const user = 1\nuser.name');
      await page.close();
    });

    test('leaving the word while the provider works aborts its signal', async () => {
      const { page } = await open('', { provider: () => new Promise(() => {}), builtIn: false });
      await page.keyboard.type('co');
      await page.waitForFunction(() => window.app.asked.length === 1);
      assert.equal(await page.evaluate(() => window.app.asked[0].signal.aborted), false);
      await page.keyboard.type(' ');
      assert.equal(await page.evaluate(() => window.app.asked[0].signal.aborted), true);
      await page.close();
    });

    // The box of the letter at an offset as the browser draws it, from the corner of the editor.
    const letterAt = (page, offset) =>
      page.evaluate((offset) => {
        const { core } = window.view;
        const line = core.lineAt(offset);
        let column = offset - core.lineStart(line);
        const el = document.querySelector(`#a [data-line="${line}"]`);
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let node = walker.nextNode();
        while (column >= node.data.length) {
          column -= node.data.length;
          node = walker.nextNode();
        }
        const range = document.createRange();
        range.setStart(node, column);
        range.setEnd(node, column + 1);
        const letter = range.getBoundingClientRect();
        const editor = document.getElementById('a').firstElementChild.getBoundingClientRect();
        return {
          x: letter.left - editor.left,
          middle: letter.top + letter.height / 2 - editor.top,
        };
      }, offset);
    // Checks the place in the last event against the letter the word starts with, and returns it.
    async function placed(page) {
      await settled(page);
      const { rect, range } = await page.evaluate(() => window.app.events.at(-1));
      const letter = await letterAt(page, range.start);
      const row = await page.evaluate(() => {
        const { view } = window;
        return view.caretRect(view.core.selection.head);
      });
      assert.ok(Math.abs(rect.x - letter.x) < 0.5, `x ${rect.x}, the letter ${letter.x}`);
      assert.ok(
        letter.middle > rect.y && letter.middle < rect.y + rect.height,
        `y ${rect.y}, the letter ${letter.middle}`,
      );
      assert.deepEqual([rect.width, rect.height], [row.width, row.height]);
      return rect;
    }
    const eventCount = (page) => page.evaluate(() => window.app.events.length);
    const scrollBy = (page, x, y) =>
      page.evaluate(
        ([x, y]) => {
          const scroller = document.querySelector('#a [data-scroller]');
          scroller.scrollLeft += x;
          scroller.scrollTop += y;
        },
        [x, y],
      );

    test('the place of the word stays while letters are typed and follows a scroll, with the same items', async () => {
      const above = `${'x\n'.repeat(20)}counter `;
      const { page } = await open(`${above}\n${'x\n'.repeat(20)}`, { at: above.length });
      await page.keyboard.type('co');
      await opened(page);
      const first = await placed(page);
      await page.keyboard.type('n');
      await opened(page);
      assert.deepEqual(await placed(page), first);
      const before = await eventCount(page);
      await scrollBy(page, 0, 30);
      const moved = await placed(page);
      assert.equal(moved.y, first.y - 30);
      // A sixty-fourth of a pixel can come from the browser's own rounding.
      assert.ok(Math.abs(moved.x - first.x) < 0.1);
      const same = await page.evaluate(() => {
        const [a, b] = window.app.events.slice(-2);
        return a.items === b.items;
      });
      assert.ok(same);
      // One event for the scroll, and none for frames that change nothing.
      assert.equal(await eventCount(page), before + 1);
      await page.evaluate(() => window.view.setOptions({ placeholder: 'x' }));
      await settled(page);
      assert.equal(await eventCount(page), before + 1);
      await page.close();
    });

    test('the place is on the row a wrapped word starts on', async () => {
      const { page } = await open(`counter ${'word '.repeat(60)}`, {});
      await page.evaluate(() => {
        window.view.setOptions({ softWrap: true });
      });
      await page.keyboard.type('co');
      await opened(page);
      const rect = await placed(page);
      assert.ok(rect.y > 2 * rect.height, `on row ${rect.y / rect.height}`);
      // Letter by letter until the word moves to the next row whole, and then on.
      const rows = new Set([rect.y]);
      for (let i = 0; i < 12 && rows.size < 2; i++) {
        await page.keyboard.press('Escape');
        await page.keyboard.type(' co');
        await opened(page);
        rows.add((await placed(page)).y);
        for (const letter of 'nst') {
          await page.keyboard.type(letter);
          const open = await listOf(page);
          if (open) rows.add((await placed(page)).y);
        }
      }
      assert.ok(rows.size > 1);
      await page.close();
    });

    test('the place follows a sideways scroll', async () => {
      const before = `counter ${'word '.repeat(20)}`;
      const { page } = await open(`${before}${'word '.repeat(20)}`, { at: before.length });
      await page.keyboard.type('co');
      await opened(page);
      const first = await placed(page);
      assert.ok(first.x > 0 && first.x < 600, String(first.x));
      await scrollBy(page, 25, 0);
      const moved = await placed(page);
      assert.equal(Math.round(first.x - moved.x), 25);
      assert.equal(moved.y, first.y);
      await page.close();
    });

    test('the place follows an edit above, a gap above, another font size and wrapping', async () => {
      const { page } = await open(`${'long words '.repeat(12)}\ncounter `);
      await page.keyboard.type('co');
      await opened(page);
      const steps = [
        () => window.view.apply(() => window.view.core.replace(0, 0, 'one\n')),
        () => window.view.setDecorations([{ kind: 'gap', line: 0, rows: 2 }], -1),
        () => window.view.setOptions({ softWrap: true }),
        () => window.view.setOptions({ fontSize: 18 }),
      ];
      let last = await placed(page);
      for (const step of steps) {
        const before = await eventCount(page);
        await page.evaluate(step);
        const next = await placed(page);
        assert.ok(next.y > last.y, `${step}: ${last.y} to ${next.y}`);
        assert.ok((await eventCount(page)) > before);
        last = next;
      }
      await page.close();
    });

    test('hiding the editor closes its list and sends no other place first', async () => {
      const { page } = await open('counter ');
      await page.keyboard.type('co');
      await opened(page);
      const { rect } = await page.evaluate(() => window.app.events.at(-1));
      const before = await eventCount(page);
      await page.evaluate(() => {
        document.getElementById('a').style.display = 'none';
        window.view.typeText('n');
      });
      await settled(page);
      const after = await page.evaluate((n) => window.app.events.slice(n), before);
      assert.equal(after.pop(), null);
      for (const event of after) assert.deepEqual(event.rect, rect);
      await page.close();
    });

    test('a scroll with no list open sends nothing', async () => {
      const { page } = await open(`${'x\n'.repeat(40)}counter `);
      await scrollBy(page, 0, -30);
      await settled(page);
      assert.equal(await eventCount(page), 0);
      await page.keyboard.type('co');
      await opened(page);
      await page.keyboard.press('Escape');
      await closed(page);
      const before = await eventCount(page);
      await scrollBy(page, 0, -10);
      await settled(page);
      assert.equal(await eventCount(page), before);
      await page.close();
    });

    test('opened by hand, a list says at once that it loads, then that it found nothing, until the next key', async () => {
      const { page } = await open('x ', {
        builtIn: false,
        provider: () => new Promise((resolve) => setTimeout(() => resolve([]), 200)),
      });
      await page.keyboard.press('Control+Space');
      await page.evaluate(() => window.codepad.frames(2));
      const seen = () =>
        page.evaluate(() => window.app.events.map((e) => e && [e.items.length, e.loading]));
      assert.deepEqual(await seen(), [[0, true]]);
      await page.waitForFunction(() => window.app.events.at(-1)?.loading === false);
      assert.deepEqual(await seen(), [
        [0, true],
        [0, false],
      ]);
      for (const key of ['Enter', 'ArrowLeft', 'a', 'Escape']) {
        await page.keyboard.press(key);
        await closed(page);
        await page.keyboard.press('Control+Space');
        await page.waitForFunction(() => window.app.events.at(-1)?.loading === false);
      }
      assert.equal(await textOf(page), 'x a\n');
      await page.close();
    });

    test('on an iPhone Enter makes a new line, though nothing covers the page and its keys look physical', async () => {
      const { page } = await open('counter ', { platform: 'iPhone' });
      await page.keyboard.type('co');
      const list = await opened(page);
      assert.equal(list.selected, -1);
      await page.keyboard.press('Enter');
      assert.equal(await textOf(page), 'counter co\n');
      await page.close();
    });

    test('on an iPad no row is highlighted and Enter makes a new line, until the arrows pick one', async () => {
      const { page } = await open('counter ', { platform: 'iPad' });
      await page.keyboard.type('co');
      assert.equal((await opened(page)).selected, -1);
      await page.keyboard.press('Enter');
      assert.equal(await textOf(page), 'counter co\n');
      await page.keyboard.type('cou');
      assert.equal((await opened(page)).items[0], 'counter');
      await page.keyboard.press('ArrowDown');
      await page.waitForFunction(() => window.app.events.at(-1)?.selected === 0);
      await page.keyboard.press('Enter');
      await closed(page);
      assert.equal(await textOf(page), 'counter co\ncounter');
      await page.close();
    });

    test('a word the system corrects opens nothing, and an open list follows it', async () => {
      const { page } = await open('counter ');
      const correct = (length, text) =>
        page.evaluate(
          ([length, text]) => {
            const ta = document.querySelector('#a textarea');
            const type = { inputType: 'insertReplacementText', bubbles: true };
            ta.setSelectionRange(ta.selectionStart - length, ta.selectionStart);
            ta.dispatchEvent(new InputEvent('beforeinput', type));
            ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end');
            ta.dispatchEvent(new InputEvent('input', type));
          },
          [length, text],
        );
      await page.keyboard.type('xy');
      await correct(2, 'co');
      await settled(page);
      assert.equal(await textOf(page), 'counter co');
      assert.deepEqual(await page.evaluate(() => window.app.events), []);
      await page.keyboard.type('n');
      await opened(page);
      await correct(3, 'cons');
      await settled(page);
      assert.equal(await textOf(page), 'counter cons');
      const list = await listOf(page);
      assert.deepEqual([list?.items[0], list?.range], ['const', { start: 8, end: 12 }]);
      await page.close();
    });

    test('a word in front of others is asked for by its typed part, and an accept replaces all of it', async () => {
      const { page } = await open('Orders', {
        at: 0,
        builtIn: false,
        provider: ({ word }) =>
          ['fetchOrders', 'other'].filter((l) => l.startsWith(word)).map((label) => ({ label })),
      });
      await page.keyboard.type('fe');
      const list = await opened(page);
      assert.deepEqual([list.items, list.range], [['fetchOrders'], { start: 0, end: 8 }]);
      await page.keyboard.press('Enter');
      await closed(page);
      assert.equal(await textOf(page), 'fetchOrders');
      await page.close();
    });

    test('an editor closed before it asked never asks about the text of the next one, and leaves no listener', async () => {
      const { page } = await open('');
      const result = await page.evaluate(async () => {
        const { EditorView, complete, loadCore } = window.codepad;
        window.view.destroy();
        const listeners = new Map();
        for (const [name, by] of [
          ['addEventListener', 1],
          ['removeEventListener', -1],
        ]) {
          const call = document[name].bind(document);
          document[name] = (type, ...rest) => {
            listeners.set(type, (listeners.get(type) ?? 0) + by);
            return call(type, ...rest);
          };
        }
        const m = await loadCore();
        const asked = { old: [], next: [] };
        const start = (list) => {
          const view = new EditorView(document.getElementById('a'), m, '');
          complete(view, {
            builtIn: false,
            provider: ({ word }) => {
              list.push(word);
              return [];
            },
          });
          return view;
        };
        for (let i = 0; i < 10; i++) {
          const old = start(asked.old);
          old.typeText('f');
          old.typeText('e');
          old.destroy();
          const next = start(asked.next);
          next.typeText('s');
          next.typeText('e');
          await new Promise((resolve) => setTimeout(resolve, 130));
          next.destroy();
        }
        return { asked, left: [...listeners].filter(([, count]) => count !== 0) };
      });
      assert.deepEqual(result.asked, { old: [], next: Array(10).fill('se') });
      assert.deepEqual(result.left, []);
      await page.close();
    });

    test('a listener finds the caret behind the letter just typed, so an app can place its list there', async () => {
      const { page } = await open('counter ');
      await page.evaluate(() => {
        window.places = [];
        const push = window.app.events.push.bind(window.app.events);
        const caret = () => window.view.caretRect(window.view.core.selection.head)?.x;
        window.app.events.push = (event) => {
          window.places.push(caret());
          return push(event);
        };
        window.caret = caret;
      });
      for (const letter of 'cou') {
        await page.keyboard.type(letter);
        await settled(page);
      }
      const { places, now } = await page.evaluate(() => ({
        places: window.places,
        now: window.caret(),
      }));
      assert.ok(places.length >= 2 && places.every((x) => x > 0), places.join(' '));
      assert.equal(places.at(-1), now);
      await page.close();
    });

    test('an app that moves things from its change listener keeps the list', async () => {
      const { page } = await open('// x\ncounter ');
      await page.evaluate(() => {
        const { view } = window;
        let counted = 0;
        view.setOptions({
          onChange: (change) => {
            if (change.origin === 'api') return;
            // A counter in the first line, longer with each letter, and the caret put back where it was.
            view.apply(() => view.core.replace(4, 4, String(++counted % 10)));
          },
        });
        view.typeText('c');
        view.typeText('o');
      });
      await page.waitForFunction(() => window.app.events.at(-1)?.items.length > 0);
      assert.equal(await textOf(page), '// x21\ncounter co');
      await page.close();
    });

    test('asking for the list brings a caret that was scrolled away back into view first', async () => {
      const { page } = await open(`counter ${'word '.repeat(40)}\n${'x\n'.repeat(60)}counter `);
      const asks = [
        () => page.evaluate(() => window.view.showCompletions()),
        () => page.keyboard.press('Control+Space'),
      ];
      for (const ask of asks) {
        await scrollBy(page, 200, -2000);
        await settled(page);
        assert.equal(await page.evaluate(() => window.view.visibleLines().first), 0);
        await ask();
        await opened(page);
        const { rect, caret, width, height } = await page.evaluate(() => {
          const { view } = window;
          const editor = document.getElementById('a').firstElementChild;
          return {
            rect: window.app.events.at(-1).rect,
            caret: view.caretRect(view.core.selection.head),
            width: editor.clientWidth,
            height: editor.clientHeight,
          };
        });
        assert.deepEqual(rect, caret);
        assert.ok(rect.x > 0 && rect.x < width, `x ${rect.x} of ${width}`);
        // The place starts at the top of the letters, a little under the top of their row.
        assert.ok(rect.y >= 0 && rect.y + rect.height <= height + 3, `y ${rect.y} of ${height}`);
        // The next small scroll leaves it open.
        await scrollBy(page, 0, -5);
        await settled(page);
        assert.notEqual(await listOf(page), null);
        await page.keyboard.press('Escape');
        await closed(page);
      }
      await page.close();
    });

    test('Control and Space opens the list on an empty word', async () => {
      const { page } = await open('counter ');
      // The names of the file come a moment after the colors, and an open list does not take them in.
      let list;
      for (let i = 0; i < 50 && !list?.items.includes('counter'); i++) {
        await page.keyboard.press('Escape');
        await page.keyboard.press('Control+Space');
        list = await opened(page);
      }
      assert.ok(list.items.includes('counter'), list.items.join(' '));
      assert.equal(await textOf(page), 'counter ');
      await page.close();
    });

    if (engine === chromium) {
      // Chromium's own protocol composes as Gboard does: the whole word again at each letter, with no key.
      test('a word the keyboard composes opens the list with no highlight, and an accept leaves no letter behind', async () => {
        const { page, errors } = await open('counter ');
        const cdp = await page.context().newCDPSession(page);
        const compose = (text) =>
          cdp.send('Input.imeSetComposition', {
            text,
            selectionStart: text.length,
            selectionEnd: text.length,
          });
        for (const text of ['c', 'co', 'con']) await compose(text);
        const list = await opened(page);
        assert.deepEqual([list.selected, list.range], [-1, { start: 8, end: 11 }]);
        const at = list.items.indexOf('const');
        assert.equal(await page.evaluate((at) => window.view.acceptCompletion(at), at), true);
        await closed(page);
        assert.equal(await textOf(page), 'counter const');
        await cdp.send('Input.insertText', { text: ' a' });
        assert.equal(await textOf(page), 'counter const a');
        assert.deepEqual(errors, []);
        await page.close();
      });

      test('text an iPhone or an iPad composes opens nothing, since it is not finished yet', async () => {
        for (const platform of ['iPhone', 'iPad']) {
          const { page } = await open('counter ', { platform });
          const cdp = await page.context().newCDPSession(page);
          for (const text of ['c', 'co', 'con'])
            await cdp.send('Input.imeSetComposition', {
              text,
              selectionStart: text.length,
              selectionEnd: text.length,
            });
          await settled(page);
          assert.equal(await textOf(page), 'counter con');
          assert.deepEqual(await page.evaluate(() => window.app.events), []);
          // The word it ends in opens the list at its next letter.
          await cdp.send('Input.insertText', { text: 'con' });
          await page.keyboard.type('s');
          assert.equal((await opened(page)).items[0], 'const');
          await page.close();
        }
      });

      test('text composed with keys, as an input method on a computer does, opens nothing', async () => {
        const { page } = await open('counter ');
        const cdp = await page.context().newCDPSession(page);
        await page.keyboard.down('c');
        await page.keyboard.up('c');
        await cdp.send('Input.imeSetComposition', {
          text: 'on',
          selectionStart: 2,
          selectionEnd: 2,
        });
        await settled(page);
        assert.equal(await textOf(page), 'counter con');
        assert.deepEqual(await page.evaluate(() => window.app.events), []);
        await page.close();
      });
    }

    // The list of an app: buttons, which take the focus on a press as those of react-native-web do.
    async function drawList(page) {
      await page.evaluate(() => {
        const box = document.getElementById('b');
        const push = window.app.events.push.bind(window.app.events);
        window.app.events.push = (event) => {
          box.replaceChildren(
            ...(event?.items ?? []).map((item, index) => {
              const row = document.createElement('div');
              row.tabIndex = 0;
              row.textContent = item.label;
              row.onclick = () => {
                window.accepted = window.view.acceptCompletion(index);
              };
              return row;
            }),
          );
          return push(event);
        };
      });
    }

    test('a click on the list an app draws accepts, and typing goes on in the editor', async () => {
      const { page } = await open('counter ');
      await drawList(page);
      await page.keyboard.type('co');
      await opened(page);
      await page.getByText('const', { exact: true }).click({ delay: 60 });
      assert.equal(await page.evaluate(() => window.accepted), true);
      await page.keyboard.type(' a');
      assert.equal(await textOf(page), 'counter const a');
      await page.close();
    });

    test('a click anywhere else closes the list once it ends, and blur closes it at once', async () => {
      const { page } = await open('counter ');
      await page.keyboard.type('co');
      await opened(page);
      await page.mouse.click(300, 550);
      await closed(page);
      await page.evaluate(() => window.view.focus());
      await page.keyboard.type(' co');
      await opened(page);
      await page.evaluate(() => window.view.blur());
      await closed(page);
      await page.close();
    });

    test("a letter from the app's own key row keeps the list open", async () => {
      const { page } = await open('counter ');
      await page.evaluate(() => {
        const key = document.createElement('button');
        key.id = 'key';
        key.textContent = 'n';
        key.onclick = () => window.view.typeText('n');
        document.getElementById('b').append(key);
      });
      await page.keyboard.type('co');
      await opened(page);
      await page.click('#key');
      await settled(page);
      const { range, selected } = await listOf(page);
      assert.deepEqual([range, selected], [{ start: 8, end: 11 }, 0]);
      await page.close();
    });

    test('scrolling the word out of view closes the list, and scrolling a little does not', async () => {
      const { page } = await open(`${'x\n'.repeat(20)}counter `);
      await page.evaluate(() => {
        document.getElementById('a').style.height = '120px';
      });
      await page.keyboard.type('co');
      await opened(page);
      const scrollBy = (dy) =>
        page.evaluate((dy) => {
          document.querySelector('#a [data-scroller]').scrollTop += dy;
        }, dy);
      await scrollBy(-8);
      await settled(page);
      assert.notEqual(await listOf(page), null);
      await scrollBy(-200);
      await closed(page);
      await page.close();
    });

    // Counts the scroll listeners on the window from here on.
    const countScrollListeners = (page) =>
      page.evaluate(() => {
        window.scrollListeners = 0;
        for (const [name, by] of [
          ['addEventListener', 1],
          ['removeEventListener', -1],
        ]) {
          const call = window[name].bind(window);
          window[name] = (type, ...rest) => {
            if (type === 'scroll') window.scrollListeners += by;
            return call(type, ...rest);
          };
        }
      });
    const scrollListeners = (page) => page.evaluate(() => window.scrollListeners);

    for (const [where, parents] of [
      ['a parent', 1],
      ['a parent of the parent', 2],
      ['the window', 0],
    ]) {
      test(`a scroll of ${where} closes the list once it hides the word, and only then`, async () => {
        const { page } = await open('counter ');
        await page.evaluate((parents) => {
          const host = document.getElementById('a');
          const space = () => {
            const el = document.createElement('div');
            el.style.height = '900px';
            return el;
          };
          let inner = host;
          window.moves = null;
          for (let i = 0; i < Math.max(parents, 1); i++) {
            const box = document.createElement('div');
            if (parents > 0) box.style.cssText = `height:${260 + i * 100}px;overflow:auto;`;
            inner.replaceWith(box);
            box.append(inner, space());
            inner = box;
          }
          // The outermost one is what scrolls.
          window.moves = parents > 0 ? inner : document.scrollingElement;
          // Away from the edge of the window, which would hide the word too.
          if (parents > 0) inner.style.marginTop = '150px';
          window.view.focus();
        }, parents);
        const scroll = async (by) => {
          await page.evaluate((by) => {
            window.moves.scrollTop += by;
          }, by);
          await settled(page);
        };
        await countScrollListeners(page);
        await page.keyboard.type('co');
        await opened(page);
        assert.equal(await scrollListeners(page), 1);
        const before = await eventCount(page);
        // The word is on the first line, 20 px high.
        await scroll(10);
        assert.equal(await eventCount(page), before);
        assert.notEqual(await listOf(page), null);
        await scroll(60);
        await closed(page);
        await settled(page);
        assert.equal(await scrollListeners(page), 0);
        await scroll(-70);
        assert.equal(await listOf(page), null);
        await page.keyboard.type(' co');
        await opened(page);
        assert.equal(await scrollListeners(page), 1);
        await page.evaluate(() => window.view.destroy());
        assert.equal(await scrollListeners(page), 0);
        await page.close();
      });
    }

    test('a sideways scroll of a parent closes the list too, and one behind a dialog does not', async () => {
      for (const dialog of [false, true]) {
        const { page } = await open(`counter \n${'x\n'.repeat(40)}`, { at: 8 });
        await page.evaluate((dialog) => {
          const host = document.getElementById('a');
          const box = document.createElement('div');
          box.style.cssText = 'width:400px;height:320px;overflow:auto;margin-left:300px;';
          const wide = document.createElement('div');
          wide.style.width = '2000px';
          host.replaceWith(box);
          box.append(wide);
          wide.append(host);
          if (dialog) host.style.cssText = 'position:fixed;left:720px;top:0;';
          window.moves = box;
          window.view.focus();
        }, dialog);
        await page.keyboard.type('co');
        await opened(page);
        await page.evaluate(() => {
          window.moves.scrollLeft += 200;
        });
        await settled(page);
        assert.equal((await listOf(page)) === null, !dialog);
        // The scroll of the editor in the dialog still counts.
        await scrollBy(page, 0, 300);
        await closed(page);
        await page.close();
      }
    });

    test('a page that scrolls back smoothly to the typed word keeps the list that opened on the way', async () => {
      for (const delay of [25, 120]) {
        const { page } = await open('counter ');
        await page.evaluate(() => {
          document.documentElement.style.scrollBehavior = 'smooth';
          document.getElementById('c').style.height = '3000px';
          window.scrollTo({ top: 1200, behavior: 'instant' });
        });
        await settled(page);
        // The second list starts as unseen as the first one.
        for (const word of ['co', ' co']) {
          await page.keyboard.type(word, { delay });
          // Until the page stands still.
          await page.evaluate(async () => {
            for (let still = 0, last = -1; still < 15; still++) {
              if (window.scrollY !== last) still = 0;
              last = window.scrollY;
              await window.codepad.frames(1);
            }
          });
          const caret = await page.evaluate(
            () => document.querySelector('#a [data-caret]').getBoundingClientRect().top,
          );
          assert.ok(caret >= 0 && caret < 700, `the caret is at ${caret}`);
          assert.notEqual(await listOf(page), null, `${delay} ms a letter`);
          // Seen once, it closes like any other.
          await page.evaluate(() => window.scrollTo({ top: 1200, behavior: 'instant' }));
          await closed(page);
        }
        await page.close();
      }
    });

    // What surrounds the editor, the page scroll that keeps the word in view, and where the word is then.
    for (const [name, css, inner] of [
      [
        'a static parent that hides its overflow does not clip an absolute editor',
        'height:10px;overflow:hidden;',
        'position:absolute;top:100px;left:0;',
      ],
      ['a parent without a box clips nothing', 'display:contents;overflow:hidden;', ''],
      [
        'a parent drawn larger clips where it is drawn',
        'height:200px;width:600px;overflow:auto;transform:scale(1.6);transform-origin:0 0;',
        '',
      ],
      [
        'a zoomed parent clips where it is drawn',
        'height:200px;width:600px;overflow:auto;zoom:1.5;',
        '',
      ],
    ]) {
      test(`${name}, so a scroll leaves the list open`, async () => {
        const lines = `counter\n${'x\n'.repeat(8)}`;
        const { page } = await open(lines);
        await page.evaluate(
          ([css, inner]) => {
            const host = document.getElementById('a');
            const box = document.createElement('div');
            box.style.cssText = css;
            host.replaceWith(box);
            host.style.cssText = `height:190px;${inner}`;
            box.append(host);
            document.getElementById('c').style.height = '2000px';
            window.view.focus();
          },
          [css, inner],
        );
        // The word is on the tenth row, near the bottom of what the parent shows.
        await page.keyboard.type('co');
        await opened(page);
        await page.evaluate(() => {
          document.scrollingElement.scrollTop += 12;
        });
        await settled(page);
        assert.notEqual(await listOf(page), null);
        await page.evaluate(() => {
          document.scrollingElement.scrollTop += 900;
        });
        await closed(page);
        await page.close();
      });
    }

    test('a list asked for in the frame the last one closed and the page moved stays open', async () => {
      const { page } = await open('counter ');
      await page.evaluate(() => {
        const box = document.createElement('div');
        const host = document.getElementById('a');
        box.style.cssText = 'height:260px;margin-top:150px;overflow:auto;';
        host.replaceWith(box);
        const space = document.createElement('div');
        space.style.height = '900px';
        box.append(host, space);
        window.moves = box;
        window.view.focus();
      });
      await page.keyboard.type('co');
      await opened(page);
      await page.evaluate(() => {
        window.view.hideCompletions();
        window.moves.scrollTop += 100;
        window.view.showCompletions();
      });
      await settled(page);
      assert.notEqual(await listOf(page), null);
      await page.close();
    });

    test('no scroll listener is on the page without an open list', async () => {
      const { page } = await open('counter ');
      await countScrollListeners(page);
      await page.keyboard.type('c x');
      await settled(page);
      assert.equal(await scrollListeners(page), 0);
      await page.close();
    });

    test('read only, another language and new text close the list, and a late accept changes nothing', async () => {
      const { page } = await open('counter ');
      const closers = [
        () => window.view.setOptions({ readOnly: true }),
        () => window.view.setLanguage(''),
        () => window.view.setText('fresh ', false),
        () => window.view.apply(() => window.view.core.undo()),
      ];
      for (const close of closers) {
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.type('counter co');
        await opened(page);
        await page.evaluate(close);
        await closed(page);
        const before = await textOf(page);
        assert.equal(await page.evaluate(() => window.view.acceptCompletion(0)), false);
        assert.equal(await textOf(page), before);
        await page.evaluate(() => window.view.setOptions({ readOnly: false }));
      }
      await page.close();
    });

    test('an editor that goes away with an open list tells the app and aborts the provider', async () => {
      const { page, errors } = await open('counter ', { provider: () => new Promise(() => {}) });
      await page.keyboard.type('co');
      await opened(page);
      await page.waitForFunction(() => window.app.asked.length === 1);
      await page.evaluate(() => window.view.destroy());
      const state = await page.evaluate(() => [
        window.app.events.at(-1),
        window.app.asked[0].signal.aborted,
      ]);
      assert.deepEqual(state, [null, true]);
      await settled(page);
      assert.deepEqual(errors, []);
      await page.close();
    });

    test('with the prop off typing sends no event and never asks the core', async () => {
      const { page } = await open('counter ', { off: true });
      const calls = await page.evaluate(() => {
        const list = window.view.core.completions;
        const calls = [];
        for (const name of ['sync', 'show', 'hide', 'key', 'rows', 'accept']) {
          const call = list[name].bind(list);
          list[name] = (...args) => {
            calls.push(name);
            return call(...args);
          };
        }
        window.calls = calls;
        return calls;
      });
      assert.deepEqual(calls, []);
      await page.keyboard.type('con');
      await page.keyboard.press('Control+Space');
      await page.keyboard.press('Enter');
      await settled(page);
      assert.equal(await textOf(page), 'counter con\n');
      assert.deepEqual(await page.evaluate(() => [window.app.events, window.calls]), [[], []]);
      await page.close();
    });
  });
}

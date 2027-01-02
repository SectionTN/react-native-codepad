// The suggestion list the editor draws, in Chromium and WebKit with real keys and pointers. Built as render.e2e.mjs needs.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { chromium, webkit } from 'playwright';
import { copyAssets, serve } from './harness/serve.mjs';

let server;
let base;

before(async () => {
  ({ server, base } = await serve('build/web-e2e-suggestions', copyAssets));
});

after(() => server.close());

const words = (count, detail) =>
  Array.from({ length: count }, (_, i) => ({ label: `co${String(i).padStart(4, '0')}`, detail }));
const near = (a, b, what, by = 1) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a} and ${b}`);

// What a page's own rules for every element can say, here for the elements of the list only.
const LIST = ':is([data-codepad-suggestions], [data-codepad-suggestions] *)';
const HOSTILE = `
  *${LIST} { box-sizing: border-box; margin: 7px; padding: 5px; border: 3px solid red; max-width: 50px;
    max-height: 90px; min-width: 30px; float: right; position: relative; overflow: visible; color: red;
    background: lime; opacity: 0.5; font: italic 900 30px serif; line-height: 3; letter-spacing: 2px;
    word-spacing: 9px; text-transform: uppercase; text-align: right; text-indent: 9px; direction: rtl;
    white-space: pre-wrap; transition: all 2s; animation: codepad-blink 1s infinite; transform: rotate(3deg);
    outline: 2px solid blue; text-shadow: 1px 1px red; filter: blur(1px); cursor: wait; }
  div${LIST} { display: grid; margin: 20px; padding: 10px; width: 40px; height: 40px; }
  span${LIST} { display: block; float: left; margin: 4px; padding: 4px; }`;

for (const engine of [chromium, webkit]) {
  describe(engine.name(), () => {
    let browser;
    before(async () => {
      browser = await engine.launch();
    });
    after(() => browser.close());

    // A focused editor on #a with its caret at the end of text, or at an offset. items are what its provider answers.
    async function open(
      text,
      {
        items,
        provider,
        completions = {},
        language = '',
        at = text.length,
        motion = false,
        listens = false,
        theme,
        popup,
        platform,
        csp,
        page: pageOptions,
        forcedColors,
        safe,
        layout,
        ...options
      } = {},
    ) {
      const page = await browser.newPage({
        reducedMotion: motion ? 'no-preference' : 'reduce',
        ...(forcedColors && { forcedColors }),
        ...pageOptions,
      });
      page.setDefaultTimeout(10000);
      if (safe) {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: safe });
      }
      if (platform)
        await page.addInitScript((platform) => {
          Object.defineProperty(navigator, 'platform', { get: () => platform });
        }, platform);
      if (csp)
        await page.route('**/harness/index.html*', async (route) => {
          const response = await route.fetch();
          const body = (await response.text()).replace(
            '<head>',
            `<head><meta http-equiv="Content-Security-Policy" content="${csp}">`,
          );
          await route.fulfill({ response, body });
        });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(
        `${base}/tests/web/harness/index.html?assets=/build/web-e2e-suggestions/codepad/`,
      );
      await page.waitForFunction(() => window.ready === true);
      if (layout) await page.evaluate(layout);
      await page.evaluate(
        async ({ text, language, at, options, items, provider, completions, ...look }) => {
          const { EditorView, complete, frames, loadCore, until } = window.codepad;
          const view = new EditorView(document.getElementById('a'), await loadCore(), text);
          window.view = view;
          // biome-ignore lint/security/noGlobalEval: the provider of a test runs in the page.
          const source = provider ? eval(`(${provider})`) : items && (() => items);
          const prop = {
            display: 'popup',
            builtIn: !source,
            ...completions,
            ...(source && { provider: source }),
          };
          window.app = complete(view, prop, look);
          view.setOptions(options);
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
        {
          text,
          language,
          at,
          options,
          items,
          provider: provider?.toString(),
          completions,
          listens,
          theme,
          popup,
        },
      );
      return { page, errors };
    }

    const textOf = (page) => page.evaluate(() => window.view.core.text());
    const settled = (page, n = 4) => page.evaluate((n) => window.codepad.frames(n), n);
    // The list as a person sees it, null while none shows.
    const listOf = (page) =>
      page.evaluate(() => {
        const host = document.querySelector('[data-codepad-suggestions]');
        if (!host || getComputedStyle(host).display === 'none') return null;
        const plain = ({ left, top, right, bottom, width, height }) => ({
          left,
          top,
          right,
          bottom,
          width,
          height,
        });
        const view = host.querySelector('[data-scroller]').getBoundingClientRect();
        const rows = [...host.querySelectorAll('[data-suggestion]')]
          .map((el) => ({
            index: Number(el.dataset.suggestion),
            label: el.querySelector('[data-label]').textContent,
            detail: el.querySelector('[data-detail]')?.textContent ?? '',
            selected: el.getAttribute('aria-selected') === 'true',
            box: plain(el.getBoundingClientRect()),
            text: plain(el.querySelector('[data-label]').getBoundingClientRect()),
          }))
          .sort((a, b) => a.index - b.index);
        // Those a person can see at least half of.
        const seen = rows.filter(({ box }) => {
          const x = (box.left + box.right) / 2;
          const y = (box.top + box.bottom) / 2;
          return x > view.left && x < view.right && y > view.top && y < view.bottom;
        });
        return {
          kind: host.dataset.codepadSuggestions,
          box: plain(host.firstElementChild.getBoundingClientRect()),
          rows: seen,
          made: rows.length,
          selected: rows.find((row) => row.selected)?.label ?? null,
          message: host.querySelector('[data-message]')?.textContent || null,
        };
      });
    // Waits until rows show, and until its keys accept.
    async function opened(page) {
      await page.waitForFunction(
        () =>
          window.view.suggestionsView.phase === 'open' &&
          document.querySelector('[data-suggestion]'),
      );
      await page.waitForTimeout(100);
      return listOf(page);
    }
    const closed = (page) =>
      page.waitForFunction(() => {
        const host = document.querySelector('[data-codepad-suggestions]');
        return !host || host.style.display === 'none';
      });
    async function dismiss(page) {
      await page.keyboard.press('Escape');
      await closed(page);
    }
    // The box of the row of text a letter is on, and the left edge of the letter, as the browser draws them.
    const letterAt = (page, offset, id = 'a') =>
      page.evaluate(
        ([offset, id]) => {
          const { core, layout } = window.view;
          const line = core.lineAt(offset);
          const el = document.querySelector(`#${id} [data-line="${line}"]`);
          let column = offset - core.lineStart(line);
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
          const box = el.getBoundingClientRect();
          const root = document.getElementById(id).firstElementChild;
          const height =
            (layout.rowHeight * root.getBoundingClientRect().height) / root.offsetHeight;
          const row = Math.floor((letter.top + letter.height / 2 - box.top) / height);
          const top = box.top + row * height;
          return { left: letter.left, top, bottom: top + height };
        },
        [offset, id],
      );
    // Letters from a keyboard on the screen, which sends no keys that say where they are.
    const tapKeys = async (page, letters) => {
      for (const letter of letters)
        await page.evaluate((letter) => {
          const ta = document.querySelector('#a textarea');
          const type = { inputType: 'insertText', data: letter, bubbles: true };
          ta.dispatchEvent(new InputEvent('beforeinput', type));
          ta.setRangeText(letter, ta.selectionStart, ta.selectionEnd, 'end');
          ta.dispatchEvent(new InputEvent('input', type));
        }, letter);
    };
    // A keyboard over all of the page but its top height px, null for none.
    const setKeyboard = (page, height) =>
      page.evaluate(async (height) => {
        if (height === null) delete window.visualViewport.height;
        else
          Object.defineProperty(window.visualViewport, 'height', {
            configurable: true,
            get: () => height,
          });
        window.visualViewport.dispatchEvent(new Event('resize'));
        await window.codepad.frames(3);
      }, height);
    const phone = { viewport: { width: 390, height: 700 }, hasTouch: true };
    const phoneLayout = () => {
      Object.assign(document.getElementById('a').style, { width: '390px', height: '700px' });
      document.getElementById('b').remove();
    };

    describe('the popup', () => {
      test('its labels stand under the typed word, 4 below the line, in the frame of the letter', async () => {
        const { page, errors } = await open('const counter = 1\nlet x = ', {
          items: [
            { label: 'count', kind: 'function', detail: 'math' },
            { label: 'counter' },
            { label: 'constant' },
          ],
        });
        await page.keyboard.type('co');
        const first = await opened(page);
        const word = await letterAt(page, 26);
        assert.deepEqual(
          first.rows.map((row) => row.label),
          ['constant', 'count', 'counter'],
        );
        assert.equal(first.selected, 'constant');
        near(first.rows[0].text.left, word.left, 'the label and the word');
        near(first.rows[0].box.top, word.bottom + 4, 'the first row and the line');
        // A letter and what it leaves of the list come in one frame.
        const labels = await page.evaluate(async () => {
          window.view.typeText('u');
          await window.codepad.frames(1);
          return [...document.querySelectorAll('[role="option"] [data-label]')].map(
            (el) => el.textContent,
          );
        });
        assert.deepEqual(labels, ['count', 'counter']);
        const next = await listOf(page);
        near(next.rows[0].text.left, word.left, 'the label after a letter');
        assert.equal(next.rows[1].box.height, 28);
        assert.deepEqual(errors, []);
        await page.close();
      });

      test('it opens above a line at the bottom of the window, stays there, and never covers the line', async () => {
        const { page } = await open(`${'x\n'.repeat(60)}`, {
          items: words(20),
          layout: () => {
            document.getElementById('a').style.height = '700px';
          },
        });
        await page.keyboard.type('co');
        const list = await opened(page);
        const word = await letterAt(page, 120);
        assert.equal(list.rows.length, 8);
        near(list.rows.at(-1).box.bottom, word.top - 4, 'the last row and the line');
        // Fewer rows keep their place at the line.
        await page.keyboard.type('19');
        await settled(page);
        const one = await listOf(page);
        assert.equal(one.rows.length, 1);
        near(one.rows[0].box.bottom, word.top - 4, 'the only row and the line');
        await page.close();
      });

      test('a scroll of the page moves it with the word in the same frame', async () => {
        const { page } = await open('let x = 1\n', {
          items: words(4),
          layout: () => {
            document.getElementById('a').style.marginTop = '200px';
            document.getElementById('c').style.height = '2000px';
          },
        });
        await page.keyboard.type('co');
        const before = await opened(page);
        const moved = await page.evaluate(
          () =>
            new Promise((resolve) => {
              const option = () =>
                document.querySelector('[role="option"]').getBoundingClientRect().top;
              // Asked for after the editor's own frame, so it runs behind it in the same one.
              window.addEventListener(
                'scroll',
                () => requestAnimationFrame(() => resolve(option())),
                { once: true, capture: true },
              );
              window.scrollBy(0, 57);
            }),
        );
        near(moved, before.rows[0].box.top - 57, 'the row after the scroll', 0.5);
        await page.close();
      });

      test('it shows in front of an open dialog and takes clicks there', async () => {
        const { page } = await open('', {
          items: words(4),
          layout: () => {
            const dialog = document.createElement('dialog');
            document.body.append(dialog);
            dialog.append(document.getElementById('a'));
            dialog.showModal();
          },
        });
        await page.keyboard.type('co');
        const list = await opened(page);
        const { left, top } = list.rows[2].text;
        assert.ok(
          await page.evaluate(
            ([x, y]) => !!document.elementFromPoint(x, y)?.closest('[data-codepad-suggestions]'),
            [left + 5, top + 5],
          ),
        );
        await page.mouse.click(left + 5, top + 5);
        assert.equal(await textOf(page), 'co0002');
        await page.close();
      });

      test('an editor of three lines in a parent that hides its overflow gets a full list', async () => {
        const { page } = await open('let x = 1\n', {
          items: words(20),
          layout: () => {
            const box = document.createElement('div');
            box.style.cssText = 'height:60px;overflow:hidden;position:relative;';
            document.getElementById('a').replaceWith(box);
            const host = document.createElement('div');
            host.id = 'a';
            host.style.cssText = 'height:60px;width:600px;';
            box.append(host);
          },
        });
        await page.keyboard.type('co');
        const list = await opened(page);
        assert.equal(list.rows.length, 8);
        const last = list.rows[7].text;
        assert.equal(
          await page.evaluate(
            ([x, y]) =>
              document.elementFromPoint(x, y)?.closest('[role="option"]')?.dataset.suggestion,
            [last.left + 5, last.top + 5],
          ),
          '7',
        );
        await page.close();
      });

      test('it stands under the word of an editor that a transform draws smaller', async () => {
        const { page } = await open(`${'x\n'.repeat(5)}let x = `, {
          items: words(4),
          layout: () => {
            Object.assign(document.getElementById('a').style, {
              transform: 'scale(0.8)',
              transformOrigin: '0 0',
            });
          },
        });
        await page.keyboard.type('co');
        const list = await opened(page);
        const word = await letterAt(page, 18);
        near(list.rows[0].text.left, word.left, 'the label and the word');
        near(list.rows[0].box.top, word.bottom + 4, 'the first row and the line');
        assert.equal(list.rows[0].box.height, 28);
        await page.close();
      });

      test('a word that wraps over two rows keeps both of them free', async () => {
        const { page } = await open(`let x = 1 // ${'a'.repeat(100)}`, {
          items: [{ label: `co${'b'.repeat(90)}` }, { label: 'cob' }],
          at: 10,
          softWrap: true,
        });
        await page.keyboard.type(`co${'b'.repeat(80)}`);
        const list = await opened(page);
        const last = await letterAt(page, 91);
        const first = await letterAt(page, 10);
        assert.ok(last.top > first.top);
        assert.ok(
          list.rows[0].box.top >= last.bottom + 3 || list.rows.at(-1).box.bottom <= first.top - 3,
        );
        await page.close();
      });

      test('with no room for a row it closes, so a key never takes a row nobody sees', async () => {
        const { page } = await open('', {
          items: words(4),
          page: { viewport: { width: 600, height: 40 } },
        });
        await page.keyboard.type('co');
        // Long enough for its keys to accept.
        await page.waitForTimeout(300);
        assert.equal(await listOf(page), null);
        await page.keyboard.press('Enter');
        assert.equal(await textOf(page), 'co\n');
        await page.close();
      });

      test('its rows are 28 high for keys and a mouse, 40 for a finger, and stay so while it is open', async () => {
        const { page } = await open('', { items: words(4), page: phone });
        await page.keyboard.type('co');
        assert.equal((await opened(page)).rows[0].box.height, 28);
        await tapKeys(page, '0');
        await settled(page);
        assert.equal((await listOf(page)).rows[0].box.height, 28);
        await dismiss(page);
        await tapKeys(page, ' co');
        assert.equal((await opened(page)).rows[0].box.height, 40);
        await dismiss(page);
        await page.keyboard.type(' co');
        assert.equal((await opened(page)).rows[0].box.height, 28);
        await dismiss(page);
        // A finger on a button of the app.
        await page.evaluate(() => {
          const button = document.createElement('button');
          button.id = 'ask';
          button.textContent = 'ask';
          button.onclick = () => window.view.showCompletions();
          document.body.append(button);
        });
        await page.locator('#ask').tap();
        assert.equal((await opened(page)).rows[0].box.height, 40);
        await page.close();
      });

      test('at twice the font size the rows grow with a label of 20, and nothing overlaps', async () => {
        const { page } = await open('', {
          items: [
            { label: 'connect', kind: 'function', detail: 'network' },
            { label: 'copy', detail: 'text' },
          ],
          fontSize: 28,
        });
        await page.keyboard.type('co');
        const list = await opened(page);
        assert.equal(list.rows[0].box.height, 36);
        const sizes = await page.evaluate(() =>
          ['label', 'detail'].map(
            (part) => getComputedStyle(document.querySelector(`[data-${part}]`)).fontSize,
          ),
        );
        assert.deepEqual(sizes, ['20px', '18px']);
        const word = await letterAt(page, 0);
        near(list.rows[0].text.left, word.left, 'the label and the word', 40);
        const clear = await page.evaluate(() => {
          const [label, detail] = ['label', 'detail'].map((part) =>
            document.querySelector(`[data-${part}]`).getBoundingClientRect(),
          );
          return detail.left - label.right;
        });
        assert.ok(clear >= 8, `${clear} between a label and its detail`);
        await page.close();
      });

      test('a long row gives up its detail first, then the end of its label', async () => {
        const { page } = await open('', {
          items: [
            { label: 'co', detail: 'd'.repeat(80) },
            { label: `co${'n'.repeat(38)}`, detail: 'a detail that is long' },
            { label: `co${'m'.repeat(90)}`, detail: 'gone' },
          ],
        });
        await page.keyboard.type('co');
        const list = await opened(page);
        assert.equal(list.box.width, 422);
        const parts = await page.evaluate(() =>
          [...document.querySelectorAll('[role="option"]')].map((el) => {
            const [label, detail] = ['label', 'detail'].map((p) => el.querySelector(`[data-${p}]`));
            const row = el.getBoundingClientRect();
            return {
              cut: label.scrollWidth > label.clientWidth,
              end: row.right - label.getBoundingClientRect().right,
              detail: detail.clientWidth,
            };
          }),
        );
        const [short, long, middle] = parts;
        assert.ok(!short.cut && short.detail > 200, JSON.stringify(parts));
        assert.ok(!middle.cut && middle.detail < 160, JSON.stringify(parts));
        assert.ok(long.cut && long.detail === 0 && long.end >= 9, JSON.stringify(parts));
        await page.close();
      });

      test('it is as wide as its widest label and detail, and never gets narrower while open', async () => {
        const { page } = await open('', {
          items: [
            { label: 'copper', detail: 'x' },
            { label: 'copyOfTheWholeDocument', detail: 'documents' },
          ],
        });
        await page.keyboard.type('co');
        const wide = await opened(page);
        assert.ok(wide.box.width > 250 && wide.box.width < 420, String(wide.box.width));
        const cut = await page.evaluate(() =>
          [...document.querySelectorAll('[data-label], [data-detail]')].some(
            (el) => el.scrollWidth > el.clientWidth,
          ),
        );
        assert.equal(cut, false);
        await page.keyboard.type('pp');
        await settled(page);
        const narrow = await listOf(page);
        assert.deepEqual([narrow.rows.length, narrow.box.width], [1, wide.box.width]);
        await page.close();
      });

      test('an emoji and an Arabic label are drawn whole, with the badge on the left', async () => {
        const { page } = await open('', {
          items: [
            { label: 'co\u{1F469}\u200D\u{1F4BB}de', kind: 'function' },
            { label: 'عدد_الصفوف', filterText: 'count', kind: 'variable', detail: 'co' },
            { label: 'co\u0301de', filterText: 'code', kind: 'constant' },
          ],
        });
        await page.keyboard.type('co');
        await opened(page);
        const rows = await page.evaluate(() =>
          [...document.querySelectorAll('[role="option"]')].map((el) => {
            const label = el.querySelector('[data-label]');
            return {
              parts: [...label.childNodes].map((node) => node.textContent),
              text: label.textContent,
              cut: label.scrollWidth > label.clientWidth,
              badge:
                el.querySelector('[data-badge]').getBoundingClientRect().right <=
                label.getBoundingClientRect().left,
            };
          }),
        );
        for (const { parts, cut, badge } of rows) {
          assert.ok(badge && !cut);
          for (const part of parts)
            assert.ok(
              !/^(\p{M}|\u200D|[\uDC00-\uDFFF])|([\uD800-\uDBFF]|\u200D)$/u.test(part),
              part,
            );
        }
        assert.ok(rows.some((row) => row.text === 'عدد_الصفوف'));
        await page.close();
      });

      test('the letters that matched are bold and in the color of the theme, on the highlighted row too', async () => {
        const { page } = await open('', {
          items: [{ label: 'content', kind: 'function', detail: 'dom' }, { label: 'copy' }],
          popup: { selected: '#0550ae' },
        });
        await page.keyboard.type('co');
        await opened(page);
        const looks = () =>
          page.evaluate(() =>
            [...document.querySelectorAll('[role="option"]')].map((el) => {
              const label = el.querySelector('[data-label]');
              const [first, rest] = label.childNodes;
              const style = getComputedStyle(first);
              return [
                first.textContent,
                rest.textContent,
                style.fontWeight,
                style.color,
                getComputedStyle(label).color,
              ];
            }),
          );
        const colors = await page.evaluate(() => {
          const probe = document.createElement('i');
          document.body.append(probe);
          const { match, selectedMatch, foreground, selectedForeground } = window.view.o.popup;
          return [match, selectedMatch, foreground, selectedForeground].map((color) => {
            probe.style.color = color;
            return getComputedStyle(probe).color;
          });
        });
        const [match, selectedMatch, foreground, selectedForeground] = colors;
        assert.ok(match !== selectedMatch && foreground !== selectedForeground);
        assert.deepEqual(await looks(), [
          ['co', 'ntent', '700', selectedMatch, selectedForeground],
          ['co', 'py', '700', match, foreground],
        ]);
        await page.keyboard.press('ArrowDown');
        await settled(page);
        assert.deepEqual(await looks(), [
          ['co', 'ntent', '700', match, foreground],
          ['co', 'py', '700', selectedMatch, selectedForeground],
        ]);
        await page.close();
      });

      test('rules of the page for its body, for every element, div and span change nothing in the list', async () => {
        const items = [
          { label: 'connect', kind: 'function', detail: 'net' },
          { label: 'copy' },
          ...words(20),
        ];
        for (const [display, pick] of [
          ['popup', 'ArrowDown'],
          ['strip', 'Shift'],
        ]) {
          const looks = [];
          for (const css of ['', HOSTILE]) {
            const { page } = await open('', { items, completions: { display } });
            if (css) {
              await page.addStyleTag({ content: css });
              await page.evaluate(() => {
                document.body.style.cssText =
                  'margin:0;text-transform:uppercase;letter-spacing:4px;direction:rtl;line-height:3;';
                document.getElementById('a').style.cssText =
                  'text-transform:none;letter-spacing:normal;direction:ltr;line-height:normal;';
              });
            }
            await page.keyboard.type('co');
            await opened(page);
            await page.keyboard.press(pick);
            await settled(page);
            // Every element of the list with its box and all of its computed style.
            looks.push(
              await page.evaluate(() =>
                [...document.querySelectorAll('[data-codepad-suggestions] > :first-child *')].map(
                  (el) => {
                    const list = document.querySelector(
                      '[data-codepad-suggestions] > :first-child',
                    );
                    const from = list.getBoundingClientRect();
                    const { left, top, width, height } = el.getBoundingClientRect();
                    const drawn = el.getClientRects().length > 0;
                    const style = getComputedStyle(el);
                    return [
                      el.textContent,
                      drawn && left - from.left,
                      drawn && top - from.top,
                      width,
                      height,
                      ...[...style].map((name) => `${name}: ${style.getPropertyValue(name)}`),
                    ];
                  },
                ),
              ),
            );
            await page.close();
          }
          const [clean, hostile] = looks;
          assert.equal(clean.length, hostile.length);
          for (const [i, look] of clean.entries())
            assert.deepEqual(
              hostile[i].filter((value, k) => value !== look[k]),
              [],
              `${display}: ${look[0]}`,
            );
        }
      });

      test('a page that darkens behind its dialogs stays light behind the list, and a dialog stays dark', async () => {
        const { page } = await open('', { items: words(3), csp: "style-src 'nonce-page'" });
        const dark = 'rgba(0, 0, 0, 0.6)';
        await page.evaluate((dark) => {
          const style = document.createElement('style');
          style.nonce = 'page';
          style.textContent = `::backdrop { background: ${dark}; }`;
          document.head.append(style);
        }, dark);
        await page.keyboard.type('co');
        await opened(page);
        // The corner of the page away from the list, as it is drawn.
        const clip = { x: 400, y: 300, width: 4, height: 4 };
        const open_ = await page.screenshot({ clip });
        await dismiss(page);
        assert.deepEqual(await page.screenshot({ clip }), open_);
        const backdrop = await page.evaluate(() => {
          const dialog = document.createElement('dialog');
          document.body.append(dialog);
          dialog.showModal();
          return getComputedStyle(dialog, '::backdrop').backgroundColor;
        });
        assert.equal(backdrop, dark);
        await page.close();
      });

      test('something that gets higher above the editor moves the list with the line', async () => {
        const inScroller = () => {
          const box = document.createElement('div');
          box.style.cssText = 'height:200px;overflow:auto;';
          document.getElementById('a').replaceWith(box);
          const host = document.createElement('div');
          host.id = 'a';
          host.style.cssText = 'height:300px;width:600px;';
          box.append(host);
        };
        for (const [name, layout] of [
          ['in the page', () => {}],
          ['in a scroller that cuts the editor', inScroller],
          ['in a scroller that cuts the top of the line', inScroller],
        ]) {
          const { page } = await open('let x = 1\n', { items: words(4), layout });
          await page.keyboard.type('co');
          await opened(page);
          const cut = name.includes('top');
          // The upper part of the typed line goes out of the scroller, and with it where the textarea stands.
          if (cut)
            await page.evaluate(() => {
              document.getElementById('a').parentElement.scrollTop = 28;
            });
          await settled(page);
          for (const height of [60, 61, 20]) {
            await page.evaluate(
              ([height, cut]) => {
                const banner = document.getElementById('banner') ?? document.createElement('div');
                banner.id = 'banner';
                banner.style.height = `${height}px`;
                const host = document.getElementById('a');
                (cut ? host.parentElement : host).before(banner);
              },
              [height, cut],
            );
            const word = await letterAt(page, 10);
            await page
              .waitForFunction((bottom) => {
                const row = document.querySelector('[role="option"]').getBoundingClientRect();
                return Math.abs(row.top - bottom - 4) <= 1;
              }, word.bottom)
              .catch(() => assert.fail(`${name}, ${height} px: the list stayed behind`));
          }
          await page.close();
        }
      });

      test('a panel that opens beside the editor moves the list with the word of a line that is cut at its sides', async () => {
        const long = `${'long words '.repeat(12)}\n`;
        const { page } = await open(`${long}${'long words '.repeat(12)}`, {
          items: words(4),
          at: long.length,
        });
        await page.keyboard.type('co');
        await opened(page);
        for (const width of [90, 40]) {
          await page.evaluate((width) => {
            document.getElementById('a').style.marginLeft = `${width}px`;
          }, width);
          const word = await letterAt(page, long.length);
          await page
            .waitForFunction((left) => {
              const label = document.querySelector('[role="option"] [data-label]');
              return Math.abs(label.getBoundingClientRect().left - left) <= 1;
            }, word.left)
            .catch(() => assert.fail(`${width} px: the list stayed behind`));
        }
        await page.close();
      });

      test('an open list that nothing happens to draws nothing and reads no place', async () => {
        for (const display of ['popup', 'strip']) {
          const { page } = await open('', {
            items: words(50),
            completions: { display },
            motion: true,
          });
          await page.keyboard.type('co');
          await opened(page);
          await page.waitForTimeout(500);
          const idle = await page.evaluate(async () => {
            const count = { draws: 0, reads: 0 };
            const view = window.view.suggestionsView;
            const draw = view.draw.bind(view);
            view.draw = (seen) => {
              count.draws++;
              draw(seen);
            };
            const read = Element.prototype.getBoundingClientRect;
            Element.prototype.getBoundingClientRect = function () {
              count.reads++;
              return read.call(this);
            };
            await new Promise((resolve) => setTimeout(resolve, 1200));
            return count;
          });
          assert.deepEqual(idle, { draws: 0, reads: 0 }, display);
          await page.close();
        }
      });

      test('it fades at the top and the bottom where more rows follow, and not when all of them show', async () => {
        const { page } = await open('', { items: words(30) });
        const faded = () =>
          page.evaluate(() => {
            const style = getComputedStyle(
              document.querySelector('[data-codepad-suggestions] [data-scroller]'),
            );
            const colors = (style.maskImage || style.webkitMaskImage).match(/rgba?\([^)]*\)/g) ?? [
              '',
              '',
            ];
            return [colors[0], colors.at(-1)].map((color) => color === 'rgba(0, 0, 0, 0)');
          });
        await page.keyboard.type('co');
        await opened(page);
        assert.deepEqual(await faded(), [false, true]);
        await page.keyboard.press('PageDown');
        await page.keyboard.press('PageDown');
        await settled(page);
        assert.deepEqual(await faded(), [true, true]);
        await page.keyboard.press('ArrowUp');
        for (let i = 0; i < 16; i++) await page.keyboard.press('ArrowUp');
        await settled(page);
        assert.deepEqual(await faded(), [true, false]);
        await page.keyboard.type('2');
        await settled(page);
        const { rows, made } = await listOf(page);
        assert.deepEqual([rows.length < made, await faded()], [true, [false, true]]);
        await page.keyboard.type('9');
        await settled(page);
        assert.deepEqual([(await listOf(page)).made, await faded()], [1, [false, false]]);
        await page.close();
      });

      test('the row the arrows go to is never the one that fades', async () => {
        // Eight rows, three, two and one.
        for (const height of [768, 210, 130, 62]) {
          const { page } = await open('', {
            items: words(30),
            page: { viewport: { width: 700, height } },
          });
          await page.keyboard.type('co');
          const { rows } = await opened(page);
          // Whether a part of the highlighted row lies where the list fades.
          const look = () =>
            page.evaluate(() => {
              const el = document.querySelector('[data-codepad-suggestions] [data-scroller]');
              const row = el.querySelector('[aria-selected="true"]')?.getBoundingClientRect();
              const list = el.getBoundingClientRect();
              const style = getComputedStyle(el);
              const colors = (style.maskImage || style.webkitMaskImage).match(/rgba?\([^)]*\)/g);
              const [top, bottom] = [colors?.[0], colors?.at(-1)].map(
                (c) => c === 'rgba(0, 0, 0, 0)',
              );
              const seen = (index) => {
                const next = el
                  .querySelector(`[data-suggestion="${index}"]`)
                  ?.getBoundingClientRect();
                return !!next && next.top >= list.top - 0.5 && next.bottom <= list.bottom + 0.5;
              };
              const index = Number(el.querySelector('[aria-selected="true"]')?.dataset.suggestion);
              return {
                before: index === 0 || seen(index - 1),
                after: index === 29 || seen(index + 1),
                at: Number(el.querySelector('[aria-selected="true"]')?.dataset.suggestion),
                whole: !!row && row.top >= list.top - 0.5 && row.bottom <= list.bottom + 0.5,
                fades:
                  (top && row.top < list.top + 13) || (bottom && row.bottom > list.bottom - 13),
              };
            });
          const keys = [
            ...Array(12).fill('ArrowDown'),
            ...Array(12).fill('ArrowUp'),
            'ArrowUp',
            'ArrowUp',
            'ArrowDown',
            'ArrowDown',
            ...Array(5).fill('PageDown'),
            ...Array(3).fill('PageUp'),
          ];
          for (const [i, key] of keys.entries()) {
            await page.keyboard.press(key);
            await settled(page, 2);
            const { at, whole, fades, before, after } = await look();
            const where = `${rows.length} rows, key ${i} ${key}, row ${at}`;
            assert.ok(whole, `${where} is cut`);
            assert.ok(!fades, `${where} fades`);
            // The row it goes to next is in view already.
            const next = { ArrowDown: after, ArrowUp: before }[key] ?? true;
            assert.ok(next || rows.length < 2, `${where} has no row ahead`);
          }
          // Out of view by a wheel, then the next key brings it back from the other side.
          await page.evaluate(() => {
            const el = document.querySelector('[data-codepad-suggestions] [data-scroller]');
            el.scrollTop = el.scrollTop > 300 ? 0 : 700;
          });
          await settled(page);
          await page.keyboard.press('ArrowDown');
          await settled(page);
          const { whole, fades } = await look();
          assert.ok(whole && !fades, `${rows.length} rows, after a wheel`);
          await page.close();
        }
      });

      test('a popup that gets lower keeps the highlighted row in view, and leaves the scroll of a person alone', async () => {
        const { page } = await open('', {
          items: words(8),
          page: { viewport: { width: 700, height: 768 } },
        });
        await page.keyboard.type('co');
        assert.equal((await opened(page)).rows.length, 8);
        await page.keyboard.press('ArrowUp');
        await settled(page);
        const state = async () => {
          const { rows, selected } = await listOf(page);
          const named = await page.evaluate(() => {
            const id = document.querySelector('#a textarea').getAttribute('aria-activedescendant');
            return document.getElementById(id)?.dataset.suggestion;
          });
          return { shown: rows.map((row) => row.index), selected, named };
        };
        await page.setViewportSize({ width: 700, height: 130 });
        await settled(page);
        assert.deepEqual(await state(), { shown: [6, 7], selected: 'co0007', named: '7' });
        await page.evaluate(() => {
          document.querySelector('[data-codepad-suggestions] [data-scroller]').scrollTop = 0;
          window.view.setOptions({ placeholder: 'x' });
        });
        await settled(page);
        // The window gets wider and not lower.
        await page.setViewportSize({ width: 720, height: 130 });
        await settled(page);
        assert.deepEqual((await state()).shown, [0, 1]);
        await page.keyboard.press('Enter');
        assert.equal(await textOf(page), 'co0007');
        await page.close();
      });
    });

    describe('keys', () => {
      test('5,000 items make fewer than 40 rows, and the highlight goes around all of them', async () => {
        const { page } = await open('', { items: words(5000) });
        await page.keyboard.type('co');
        const first = await opened(page);
        assert.ok(first.made < 40, String(first.made));
        await page.keyboard.press('ArrowUp');
        await settled(page);
        const last = await listOf(page);
        assert.equal(last.selected, 'co4999');
        assert.equal(last.rows.at(-1).label, 'co4999');
        assert.ok(last.made < 40, String(last.made));
        await page.keyboard.press('ArrowDown');
        await settled(page);
        assert.equal((await listOf(page)).selected, 'co0000');
        for (let i = 0; i < 101; i++) await page.keyboard.press('ArrowDown');
        await settled(page);
        const next = await listOf(page);
        assert.equal(next.selected, 'co0101');
        // One more row behind it.
        assert.equal(next.rows.at(-1).label, 'co0102');
        await page.keyboard.press('Enter');
        assert.equal(await textOf(page), 'co0101');
        await page.close();
      });

      test('Page Down and Page Up move by the rows that show', async () => {
        const { page } = await open('', {
          items: words(40),
          page: { viewport: { width: 700, height: 400 } },
        });
        await page.keyboard.type('co');
        const { rows } = await opened(page);
        assert.ok(rows.length >= 3 && rows.length < 8, String(rows.length));
        const selected = async (key) => {
          await page.keyboard.press(key);
          await settled(page);
          return Number((await listOf(page)).selected.slice(2));
        };
        assert.equal(await selected('PageDown'), rows.length);
        assert.equal(await selected('PageDown'), rows.length * 2);
        assert.equal(await selected('PageUp'), rows.length);
        for (let i = 0; i < 12; i++) await page.keyboard.press('PageDown');
        await settled(page);
        assert.equal((await listOf(page)).selected, 'co0039');
        await page.close();
      });

      test('an app that listens too gets its events beside the drawn list', async () => {
        const { page } = await open('', { items: words(300), listens: true });
        await page.keyboard.type('co');
        await opened(page);
        const [items, total] = await page.evaluate(() => {
          const last = window.app.events.at(-1);
          return [last.items.length, last.total];
        });
        assert.deepEqual([items, total], [100, 300]);
        await page.evaluate(() => window.view.selectCompletion(2));
        await settled(page);
        assert.equal((await listOf(page)).selected, 'co0002');
        await page.close();
      });
    });

    describe('opened by hand', () => {
      test('it says after 300 ms that it loads, then that nothing was found, until the next key', async () => {
        const { page } = await open('x ', {
          provider: () => new Promise((resolve) => (window.answer = resolve)),
        });
        await page.keyboard.press('Control+Space');
        await page.waitForTimeout(120);
        assert.equal(await listOf(page), null);
        await page.waitForFunction(() => document.querySelector('[data-message]')?.textContent);
        const loading = await listOf(page);
        assert.deepEqual([loading.message, loading.made], ['Loading suggestions', 0]);
        await page.evaluate(() => window.answer([]));
        await settled(page);
        const empty = await listOf(page);
        assert.deepEqual([empty.message, empty.made], ['No suggestions', 0]);
        // A click on it takes nothing.
        await page.mouse.click(empty.box.left + 40, empty.box.top + 10);
        assert.equal(await textOf(page), 'x ');
        await page.keyboard.press('Enter');
        await closed(page);
        assert.equal(await textOf(page), 'x \n');
        await page.close();
      });

      test('an answer that comes before 300 ms shows no loading row, and its items take the place of one that shows', async () => {
        const { page } = await open('x ', {
          provider: () => new Promise((resolve) => (window.answer = resolve)),
          completions: { labels: { loading: 'Un instant' } },
        });
        await page.evaluate(() => {
          window.messages = [];
          const look = () => {
            const text = document.querySelector('[data-message]')?.textContent;
            if (text) window.messages.push(text);
            requestAnimationFrame(look);
          };
          look();
        });
        const ask = () => page.keyboard.press('Control+Space');
        await ask();
        await page.waitForFunction(() => window.answer);
        await page.evaluate(() => window.answer([{ label: 'one' }, { label: 'two' }]));
        assert.equal((await opened(page)).rows.length, 2);
        assert.deepEqual(await page.evaluate(() => window.messages), []);
        await dismiss(page);
        await page.evaluate(() => {
          window.answer = null;
        });
        await ask();
        await page.waitForFunction(() => window.messages.length > 0);
        assert.equal(await page.evaluate(() => window.messages[0]), 'Un instant');
        await page.evaluate(() => window.answer([{ label: 'one' }, { label: 'two' }]));
        const list = await opened(page);
        assert.deepEqual([list.rows.length, list.message], [2, null]);
        await page.close();
      });

      test('typing never says that it loads or that nothing was found', async () => {
        const { page } = await open('', {
          provider: () => new Promise((resolve) => (window.answer = resolve)),
        });
        await page.keyboard.type('co');
        await page.waitForTimeout(450);
        assert.equal(await listOf(page), null);
        await page.evaluate(() => window.answer([]));
        await settled(page);
        assert.equal(await listOf(page), null);
        // Letters after asking by hand.
        await page.keyboard.type(' ');
        await page.evaluate(() => {
          window.view.showCompletions();
          // Before the frame that would draw the list.
          for (const letter of 'co') window.view.typeText(letter);
        });
        await page.waitForTimeout(450);
        assert.equal(await listOf(page), null);
        await page.close();
      });
    });

    describe('a pointer', () => {
      const middle = ({ left, top, height }) => [left + 5, top + height / 2];

      test('a click takes the row, and typing goes on in the editor', async () => {
        const { page, errors } = await open('', { items: words(6) });
        await page.keyboard.type('co');
        const { rows } = await opened(page);
        await page.evaluate(() => {
          window.blurs = 0;
          document.querySelector('#a textarea').addEventListener('blur', () => window.blurs++);
        });
        await page.mouse.click(...middle(rows[3].text), { delay: 40 });
        await closed(page);
        await page.keyboard.type(' a');
        assert.equal(await textOf(page), 'co0003 a');
        assert.equal(await page.evaluate(() => window.blurs), 0);
        assert.deepEqual(errors, []);
        await page.close();
      });

      test('a click takes the row that was there when it began, though another letter changed the list', async () => {
        const items = ['count', 'counter', 'constant', 'const', 'copy'];
        // The row holds another item in the end, and the chip is gone.
        for (const [display, pressed, taken] of [
          ['popup', 1, 'constant'],
          ['strip', 2, 'copy'],
        ]) {
          const { page } = await open('', {
            items: items.map((label) => ({ label })),
            completions: { display },
          });
          await page.keyboard.type('co');
          const { rows } = await opened(page);
          assert.equal(rows[pressed].label, taken);
          await page.mouse.move(...middle(rows[pressed].text));
          await page.mouse.down();
          await page.evaluate(() => window.view.typeText('u'));
          await settled(page);
          assert.deepEqual(
            (await listOf(page)).rows.map((row) => row.label),
            ['count', 'counter'],
          );
          await page.mouse.up();
          await page.waitForFunction((taken) => window.view.core.text() === taken, taken);
          assert.equal(await page.locator('[role="option"][style*="visibility"]').count(), 0);
          await page.close();
        }
      });

      test('a press that moves away, a scroll of the list and the right button take nothing', async () => {
        const { page } = await open('', { items: words(50) });
        await page.keyboard.type('co');
        const { rows } = await opened(page);
        const [x, y] = middle(rows[2].text);
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + 12, y, { steps: 4 });
        await page.mouse.move(x, y, { steps: 4 });
        await page.mouse.up();
        await page.mouse.click(x, y, { button: 'right' });
        await page.mouse.down();
        await page.evaluate(() => {
          document.querySelector('[data-codepad-suggestions] [data-scroller]').scrollTop = 20;
        });
        await settled(page);
        await page.mouse.up();
        await settled(page);
        assert.equal(await textOf(page), 'co');
        await page.mouse.click(x, y);
        assert.notEqual(await textOf(page), 'co');
        await page.close();
      });

      test('a press that ends on the chips of the next word takes none of them', async () => {
        const { page } = await open('', { items: words(9), completions: { display: 'strip' } });
        await page.keyboard.type('co');
        const { rows } = await opened(page);
        await page.mouse.move(...middle(rows[1].text));
        await page.mouse.down();
        await page.evaluate(() => {
          for (const letter of ' co') window.view.typeText(letter);
        });
        await page.waitForFunction(() => window.view.completions.current.start === 3);
        await opened(page);
        await page.mouse.up();
        await settled(page);
        assert.equal(await textOf(page), 'co co');
        await page.close();
      });

      // Text under the list, and what the page got of the presses.
      const LONG = Array.from({ length: 60 }, (_, i) => `line ${i} some text here`).join('\n');
      const caretOf = (page) => page.evaluate(() => ({ ...window.view.core.selection }));

      test('a second tap while the strip stays reaches neither the text nor a button under it', async () => {
        const { page } = await open(`\n${LONG}`, {
          at: 0,
          items: words(6),
          completions: { display: 'strip' },
          page: phone,
          layout: phoneLayout,
        });
        await setKeyboard(page, 400);
        await page.evaluate(() => {
          const button = document.createElement('button');
          button.style.cssText = 'position:fixed;left:200px;top:340px;width:190px;height:80px;';
          button.onclick = () => {
            window.hit = true;
          };
          document.body.append(button);
        });
        await tapKeys(page, 'co');
        const { rows } = await opened(page);
        await page.touchscreen.tap(...middle(rows[1].box));
        const taken = await caretOf(page);
        for (const x of [rows[1].box.left + 10, 250]) {
          await page.touchscreen.tap(x, 380);
          await settled(page);
        }
        assert.deepEqual(await caretOf(page), taken);
        assert.deepEqual(await page.evaluate(() => [window.view.focused, window.hit]), [
          true,
          undefined,
        ]);
        assert.equal((await textOf(page)).split('\n')[0], 'co0001');
        await page.close();
      });

      test('the second half of a double click on a row selects nothing under the popup, and a later click does', async () => {
        for (const motion of [true, false]) {
          const { page } = await open(`\n${LONG}`, { at: 0, items: words(6), motion });
          await page.keyboard.type('co');
          const { rows } = await opened(page);
          await page.waitForTimeout(150);
          const [x, y] = middle(rows[2].text);
          // Slower than the fade.
          await page.mouse.click(x, y, { delay: 20 });
          await page.waitForTimeout(150);
          await page.mouse.click(x + 3, y, { clickCount: 2, delay: 20 });
          await settled(page);
          assert.equal((await textOf(page)).split('\n')[0], 'co0002');
          assert.deepEqual(await caretOf(page), { anchor: 6, head: 6 });
          assert.ok(await page.evaluate(() => window.view.focused));
          await page.waitForTimeout(400);
          await page.mouse.click(x, y);
          await settled(page);
          assert.notEqual((await caretOf(page)).head, 6);
          await page.close();
        }
      });

      test('the second tap of a double tap on an item leaves the caret, also away from the first, and a later tap moves it', async () => {
        for (const display of ['popup', 'strip']) {
          const { page } = await open(`\n${LONG}`, {
            at: 0,
            items: words(6),
            completions: { display },
            page: phone,
            layout: phoneLayout,
          });
          await setKeyboard(page, 400);
          await tapKeys(page, 'co');
          const { rows } = await opened(page);
          const [x, y] = middle(rows[1].box);
          await page.touchscreen.tap(x, y);
          const taken = await caretOf(page);
          await page.waitForTimeout(130);
          await page.touchscreen.tap(x + 20, y - 40);
          await settled(page);
          assert.deepEqual(await caretOf(page), taken, display);
          assert.ok(await page.evaluate(() => window.view.focused));
          await page.waitForTimeout(400);
          await page.touchscreen.tap(x + 20, y - 40);
          await settled(page);
          assert.notDeepEqual(await caretOf(page), taken, display);
          await page.close();
        }
      });

      // An editor of one line with a button of the page right under it.
      const overButton = () => {
        Object.assign(document.getElementById('a').style, { width: '390px', height: '70px' });
        document.getElementById('b').remove();
        const button = document.createElement('button');
        button.style.cssText = 'position:absolute;left:0;top:70px;width:390px;height:300px;';
        window.hits = 0;
        button.onclick = () => window.hits++;
        document.body.append(button);
      };
      const hits = (page) => page.evaluate(() => window.hits);

      test('the second tap of a double tap on an item presses nothing of the page under the popup, and a later tap does', async () => {
        const ends = {
          nothing: () => {},
          'read only': () => window.view.setOptions({ readOnly: true }),
          removed: () => window.view.destroy(),
        };
        for (const [name, end] of Object.entries(ends))
          for (const [dx, dy] of name === 'nothing'
            ? [
                [0, 0],
                [12, 0],
                [0, 20],
              ]
            : [[0, 0]]) {
            const { page } = await open('', { items: words(6), page: phone, layout: overButton });
            await tapKeys(page, 'co');
            const { rows } = await opened(page);
            const [x, y] = middle(rows[2].box);
            await page.touchscreen.tap(x, y);
            await page.evaluate(end);
            await page.waitForTimeout(150);
            await page.touchscreen.tap(x + dx, y + dy);
            await page.waitForTimeout(60);
            assert.equal(await hits(page), 0, `${name} ${dx} ${dy}`);
            // Longer than a click takes to come after that tap.
            await page.waitForTimeout(500);
            await page.touchscreen.tap(x + dx, y + dy);
            await page.waitForTimeout(60);
            assert.equal(await hits(page), 1, `later, ${name}`);
            await page.close();
          }
      });

      test('a finger that keeps tapping where it took an item presses the page again soon', async () => {
        const { page } = await open('', { items: words(6), page: phone, layout: overButton });
        await tapKeys(page, 'co');
        const { rows } = await opened(page);
        for (let tap = 0; tap < 7; tap++) {
          await page.touchscreen.tap(...middle(rows[2].box));
          await page.waitForTimeout(200);
        }
        assert.ok((await hits(page)) >= 3, String(await hits(page)));
        await page.close();
      });

      test('the second tap takes nothing of a list that opens again at once, and a later tap does', async () => {
        for (const display of ['popup', 'strip']) {
          const { page } = await open('', {
            provider: ({ word }) =>
              ['one', 'two'].map((label) => ({
                label: word ? `co/${label} with a long name` : `${label} with a long name`,
                insertText: word ? 'src/' : label,
              })),
            completions: { display, minLength: 1 },
            page: phone,
            layout: phoneLayout,
          });
          if (display === 'strip') await setKeyboard(page, 400);
          await tapKeys(page, 'co');
          const { rows } = await opened(page);
          // Over the first item of both lists, of which the second begins where the text ends.
          const at = [rows[0].box.left + 80, rows[0].box.top + 20];
          await page.touchscreen.tap(...at);
          await page.evaluate(() => window.view.showCompletions());
          await page.waitForTimeout(120);
          assert.ok(await page.evaluate(() => window.view.completions.open), display);
          await page.touchscreen.tap(...at);
          await page.waitForTimeout(60);
          assert.equal(await textOf(page), 'src/', display);
          await page.waitForTimeout(500);
          await page.touchscreen.tap(...at);
          await settled(page);
          assert.equal(await textOf(page), 'src/one', display);
          await page.close();
        }
      });

      // Only the chips in view are on the page, and the list they came from is gone.
      test('a strip that stays after its word does not scroll, and the next list does', async () => {
        const { page } = await open('', {
          items: words(60),
          completions: { display: 'strip' },
          page: phone,
          layout: phoneLayout,
        });
        await setKeyboard(page, 400);
        await tapKeys(page, 'co');
        await opened(page);
        const scrolled = () =>
          page.evaluate(async () => {
            const el = document.querySelector('[data-codepad-suggestions] [data-scroller]');
            const { left, top } = el.getBoundingClientRect();
            const wheel = { deltaY: 900, bubbles: true, cancelable: true };
            el.dispatchEvent(
              new WheelEvent('wheel', { ...wheel, clientX: left + 50, clientY: top + 20 }),
            );
            await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
            return [el.scrollLeft, getComputedStyle(el).overflowX];
          });
        const [there] = await scrolled();
        assert.ok(there > 800, `${there}`);
        await tapKeys(page, ' ');
        await settled(page);
        assert.deepEqual(await scrolled(), [there, 'hidden']);
        await tapKeys(page, 'co');
        await opened(page);
        const again = await scrolled();
        assert.ok(again[0] > 800 && again[1] !== 'hidden', `${again}`);
        await page.close();
      });

      test('an open list takes another font of the editor in the same frame', async () => {
        const { page } = await open('', { items: words(6) });
        await page.keyboard.type('co');
        await opened(page);
        const change = (options) =>
          page.evaluate(async (options) => {
            window.view.setOptions(options);
            await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
            const { fontSize, fontFamily } = getComputedStyle(
              document.querySelector('[data-label]'),
            );
            return [fontSize, fontFamily];
          }, options);
        const [, family] = await change({});
        assert.deepEqual(await change({ fontSize: 19 }), ['19px', family]);
        assert.match((await change({ fontFamily: 'Georgia' }))[1], /^Georgia/);
        await page.close();
      });

      test('a press that ends beside the list leaves no hidden row in it', async () => {
        const { page } = await open('', {
          items: [...words(30), { label: 'cou' }, { label: 'coun' }, { label: 'count' }],
        });
        await page.keyboard.type('co');
        const { rows } = await opened(page);
        await page.mouse.move(...middle(rows[7].text));
        await page.mouse.down();
        await page.evaluate(() => window.view.typeText('u'));
        await settled(page);
        await page.mouse.move(700, 500, { steps: 3 });
        await page.mouse.up();
        await settled(page);
        const heights = await page.evaluate(() => {
          const el = document.querySelector('[data-codepad-suggestions] [data-scroller]');
          return [
            el.scrollHeight,
            el.clientHeight,
            document.querySelectorAll('[role="option"]').length,
          ];
        });
        assert.deepEqual(heights, [84, 84, 3]);
        await page.close();
      });

      // The items that have the colors of the highlighted row on a ground of their own.
      const pressedOf = (page) =>
        page.evaluate(() =>
          [...document.querySelectorAll('[data-suggestion]')]
            .filter((el) => getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)')
            .map((el) => {
              const label = el.querySelector('[data-label]');
              const probe = document.createElement('i');
              document.body.append(probe);
              probe.style.cssText = `color:${window.view.o.popup.selectedForeground};background:${window.view.o.popup.selected};`;
              const want = getComputedStyle(probe);
              assertSame(getComputedStyle(el).backgroundColor, want.backgroundColor);
              assertSame(getComputedStyle(label).color, want.color);
              probe.remove();
              return label.textContent;
              function assertSame(a, b) {
                if (a !== b) throw new Error(`${a} is not ${b}`);
              }
            }),
        );

      test('a pressed row or chip looks pressed until it lifts or moves away, and follows its item', async () => {
        const items = ['connect', 'count', 'counter'].map((label) => ({ label }));
        for (const display of ['popup', 'strip']) {
          const { page } = await open('', {
            items,
            completions: { display },
            popup: { selected: '#0550ae' },
          });
          await page.keyboard.type('co');
          const { rows } = await opened(page);
          const [x, y] = middle(rows[2].text);
          await page.mouse.move(x, y);
          await page.mouse.down();
          assert.deepEqual(await pressedOf(page), ['counter']);
          await page.evaluate(() => window.view.typeText('u'));
          await settled(page);
          assert.deepEqual(await pressedOf(page), ['counter']);
          await page.mouse.move(x + 9, y);
          assert.deepEqual(await pressedOf(page), []);
          await page.mouse.up();
          await page.mouse.down();
          await page.mouse.up();
          assert.deepEqual(await pressedOf(page), []);
          await page.close();
        }
      });

      test('a finger shows as a press after 60 ms, so one that scrolls the chips shows none', async () => {
        const { page } = await open('', {
          items: words(9),
          completions: { display: 'strip' },
          page: phone,
          layout: phoneLayout,
        });
        await tapKeys(page, 'co');
        const { rows } = await opened(page);
        const [x, y] = middle(rows[1].box);
        const touch = (type, dx = 0) =>
          page.evaluate(
            ([type, x, y]) => {
              const init = {
                pointerType: 'touch',
                clientX: x,
                clientY: y,
                bubbles: true,
                pointerId: 7,
              };
              const target = document.elementFromPoint(x, y);
              target.dispatchEvent(new PointerEvent(type, { ...init, isPrimary: true }));
            },
            [type, x + dx, y],
          );
        await touch('pointerdown');
        assert.deepEqual(await pressedOf(page), []);
        await page.waitForFunction(() =>
          [...document.querySelectorAll('[data-suggestion]')].some(
            (el) => getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)',
          ),
        );
        assert.deepEqual(await pressedOf(page), ['co0001']);
        await touch('pointerup');
        await settled(page);
        assert.deepEqual(await pressedOf(page), []);
        await touch('pointerdown');
        await touch('pointermove', 9);
        await page.waitForTimeout(120);
        assert.deepEqual(await pressedOf(page), []);
        await page.close();
      });

      test('another finger that moves and lifts elsewhere leaves the press on a chip alone', async () => {
        const { page } = await open('', {
          items: words(9),
          completions: { display: 'strip' },
          page: phone,
          layout: phoneLayout,
        });
        await tapKeys(page, 'co');
        const { rows } = await opened(page);
        const [x, y] = middle(rows[2].box);
        const chip = (type, more = {}) => ({ type, pointerId: 1, x, y, ...more });
        const send = (events) =>
          page.evaluate((events) => {
            for (const { type, pointerId, x, y } of events) {
              const init = { pointerId, pointerType: 'touch', bubbles: true, detail: 1 };
              const target = pointerId === 1 ? document.elementFromPoint(x, y) : document.body;
              const Kind = type === 'click' ? MouseEvent : PointerEvent;
              target.dispatchEvent(new Kind(type, { ...init, clientX: x, clientY: y }));
            }
          }, events);
        const other = (type, x) => ({ type, pointerId: 2, x, y: 5 });
        await send([
          chip('pointerdown'),
          other('pointerdown', 5),
          other('pointermove', 60),
          other('pointerup', 60),
        ]);
        // Longer than a click takes to come after its finger.
        await page.waitForTimeout(500);
        assert.deepEqual(await pressedOf(page), ['co0002']);
        await send([chip('pointerup'), chip('click')]);
        assert.equal(await textOf(page), 'co0002');
        await page.close();
      });

      test('a press whose end the page never hears of leaves nothing covered', async () => {
        for (const end of ['a move with no button', 'pointercancel', 'another finger']) {
          const { page } = await open('', { items: words(6) });
          await page.keyboard.type('co');
          const { rows } = await opened(page);
          const [x, y] = middle(rows[2].text);
          await page.mouse.move(x, y);
          const touch = end !== 'a move with no button';
          if (touch)
            await page.evaluate(
              ([x, y]) => {
                const init = { pointerId: 7, pointerType: 'touch', isPrimary: true, bubbles: true };
                document
                  .elementFromPoint(x, y)
                  .dispatchEvent(
                    new PointerEvent('pointerdown', { ...init, clientX: x, clientY: y }),
                  );
              },
              [x, y],
            );
          else {
            await page.evaluate(() => {
              window.addEventListener('pointerup', (e) => e.stopImmediatePropagation(), true);
            });
            await page.mouse.down();
          }
          await page.keyboard.press('Escape');
          await settled(page);
          const covered = () =>
            page.evaluate(
              ([x, y]) => !!document.elementFromPoint(x, y).closest('[data-codepad-suggestions]'),
              [x, y],
            );
          assert.equal(await covered(), true, end);
          if (touch)
            await page.evaluate((end) => {
              const again = end === 'another finger';
              const init = { pointerType: 'touch', isPrimary: true, bubbles: true };
              const type = again ? 'pointerdown' : 'pointercancel';
              const pointerId = again ? 8 : 7;
              document.body.dispatchEvent(new PointerEvent(type, { ...init, pointerId }));
            }, end);
          else {
            await page.mouse.move(600, 500);
            await page.mouse.up();
            await page.mouse.move(610, 500);
          }
          await closed(page);
          assert.equal(await covered(), false, end);
          await page.close();
        }
      });

      test('a dialog made of a div keeps the list inside, and a press on a row does not close it', async () => {
        const { page } = await open('', {
          items: words(6),
          layout: () => {
            const dialog = document.createElement('div');
            dialog.setAttribute('role', 'dialog');
            dialog.setAttribute('aria-modal', 'true');
            dialog.style.cssText = 'position:fixed;inset:40px;';
            dialog.append(document.getElementById('a'));
            document.body.append(dialog);
            window.heard = [];
            // What closes a dialog or a menu of a page at a press beside it.
            for (const type of ['pointerdown', 'mousedown', 'touchstart', 'click'])
              document.addEventListener(type, (e) => {
                window.heard.push(type);
                if (!dialog.contains(e.target)) dialog.remove();
              });
          },
        });
        await page.keyboard.type('co');
        const { rows } = await opened(page);
        assert.ok(
          await page.evaluate(
            () => !!document.querySelector('[data-codepad-suggestions]').closest('[aria-modal]'),
          ),
        );
        await page.mouse.click(...middle(rows[2].text));
        assert.equal(await textOf(page), 'co0002');
        assert.deepEqual(await page.evaluate(() => window.heard), []);
        // A press beside it still closes the list of the editor.
        await page.keyboard.type(' co');
        await opened(page);
        await page.mouse.click(300, 600);
        await closed(page);
        await page.close();
      });

      test('the wheel scrolls the list and never the page, at its ends and with nothing to scroll too', async () => {
        const layout = () => {
          document.getElementById('c').style.height = '3000px';
        };
        const pageAt = (page) => page.evaluate(() => window.scrollY);
        const { page } = await open('', { items: words(30), layout });
        await page.keyboard.type('co');
        const { rows } = await opened(page);
        await page.mouse.move(...middle(rows[1].text));
        await page.mouse.wheel(0, 100);
        await page.waitForTimeout(250);
        const scrolled = await listOf(page);
        assert.ok(scrolled.rows[0].index >= 2, String(scrolled.rows[0].index));
        for (const by of [2000, 300, 300, -3000, -300, -300]) {
          await page.mouse.wheel(0, by);
          await page.waitForTimeout(200);
        }
        assert.equal(await pageAt(page), 0);
        await page.close();
        const short = await open('', { items: words(2), layout });
        await short.page.keyboard.type('co');
        const list = await opened(short.page);
        await short.page.mouse.move(...middle(list.rows[1].text));
        for (const by of [200, 200, -200]) {
          await short.page.mouse.wheel(0, by);
          await short.page.waitForTimeout(150);
        }
        assert.equal(await pageAt(short.page), 0);
        // Beside the list it still scrolls the page.
        await short.page.mouse.move(700, 500);
        await short.page.mouse.wheel(0, 200);
        await short.page.waitForFunction(() => window.scrollY > 0);
        await short.page.close();
      });

      test('a page that locks its scrolling outside a dialog lets the list scroll', async () => {
        const { page } = await open('', {
          items: words(40),
          layout: () => {
            const dialog = document.createElement('div');
            dialog.setAttribute('role', 'dialog');
            dialog.append(document.getElementById('a'));
            document.body.append(dialog);
            window.heard = [];
            for (const type of ['wheel', 'touchmove'])
              document.addEventListener(
                type,
                (e) => {
                  window.heard.push(type);
                  if (!dialog.contains(e.target)) e.preventDefault();
                },
                { passive: false },
              );
          },
        });
        await page.keyboard.type('co');
        const { rows } = await opened(page);
        await page.mouse.move(...middle(rows[2].text));
        await page.mouse.wheel(0, 120);
        await page.waitForFunction(
          () => document.querySelector('[data-codepad-suggestions] [data-scroller]').scrollTop > 50,
        );
        await page.evaluate(() => {
          const row = document.querySelector('[data-suggestion]');
          row.dispatchEvent(new Event('touchmove', { bubbles: true, cancelable: true }));
        });
        assert.deepEqual(await page.evaluate(() => window.heard), []);
        await page.close();
      });

      test('a finger takes a row or a chip, and the keyboard stays', async () => {
        for (const display of ['popup', 'strip']) {
          const { page } = await open('', {
            items: words(6),
            completions: { display },
            page: phone,
            layout: phoneLayout,
          });
          await tapKeys(page, 'co');
          const { rows } = await opened(page);
          await page.touchscreen.tap(...middle(rows[2].text));
          await page.waitForFunction(() => window.view.core.text() === 'co0002');
          assert.ok(await page.evaluate(() => window.view.focused));
          await page.close();
        }
      });

      test('a mouse that rests where the list opens or scrolls changes no highlight, one that moves does', async () => {
        const { page } = await open('', { items: words(30) });
        await page.mouse.move(60, 90);
        await page.keyboard.type('co');
        const list = await opened(page);
        assert.ok(list.box.left < 60 && list.box.top < 90 && list.box.bottom > 90);
        // What a browser sends for a mouse that rests when the page under it changes.
        await page.mouse.move(60, 90);
        await page.waitForTimeout(150);
        assert.equal((await listOf(page)).selected, 'co0000');
        await page.mouse.wheel(0, 90);
        await page.waitForTimeout(300);
        await page.mouse.move(60, 90);
        await settled(page);
        assert.ok((await listOf(page)).rows[0].index > 0);
        assert.equal(await page.evaluate(() => window.view.completions.state.selected), 0);
        await page.mouse.move(62, 92);
        await settled(page);
        const { rows, selected } = await listOf(page);
        const under = rows.find(({ box }) => box.top <= 92 && box.bottom > 92);
        assert.equal(selected, under.label);
        await page.close();
      });
    });

    describe('one list', () => {
      test('another editor that takes the focus closes it, and an editor that goes away takes it along', async () => {
        const { page } = await open('', { items: words(4) });
        await page.evaluate(async () => {
          const { EditorView, complete, loadCore } = window.codepad;
          const other = new EditorView(document.getElementById('b'), await loadCore(), '');
          window.other = other;
          complete(other, {
            display: 'popup',
            builtIn: false,
            provider: () => [{ label: 'dove' }],
          });
        });
        const count = () =>
          page.evaluate(
            () =>
              [...document.querySelectorAll('[data-codepad-suggestions]')].filter(
                (el) => el.style.display !== 'none',
              ).length,
          );
        await page.keyboard.type('co');
        await opened(page);
        await page.evaluate(() => window.other.focus());
        await page.keyboard.type('do');
        await page.waitForFunction(() =>
          [...document.querySelectorAll('[data-label]')].some((el) => el.textContent === 'dove'),
        );
        await settled(page);
        assert.equal(await count(), 1);
        // Letters from the app's own keys need no focus, and still leave one list.
        await page.evaluate(() => {
          window.view.typeText(' ');
          window.view.typeText('c');
          window.view.typeText('o');
        });
        await opened(page);
        assert.equal(await count(), 1);
        await page.evaluate(() => {
          window.view.destroy();
          window.other.destroy();
        });
        const left = await page.evaluate(
          () => document.querySelectorAll('[data-codepad-suggestions],[role="status"]').length,
        );
        assert.equal(left, 0);
        await page.close();
      });

      test('hiding the editor or scrolling its word away closes it', async () => {
        const { page } = await open('let x = 1\n', {
          items: words(4),
          layout: () => {
            document.getElementById('c').style.height = '3000px';
          },
        });
        await page.keyboard.type('co');
        await opened(page);
        await page.evaluate(() => window.scrollTo(0, 400));
        await closed(page);
        // Letters from the app's own keys, so no blur closes the list.
        await page.evaluate(() => {
          window.scrollTo(0, 0);
          window.view.blur();
          for (const letter of ' co') window.view.typeText(letter);
        });
        await opened(page);
        await page.evaluate(() => {
          document.getElementById('a').style.display = 'none';
        });
        await closed(page);
        // For its keys too.
        assert.equal(await page.evaluate(() => window.view.completions.open), false);
        await page.close();
      });

      test('printing the page closes it first', async () => {
        const { page } = await open('', { items: words(4), motion: true });
        await page.keyboard.type('co');
        await opened(page);
        const shown = await page.evaluate(() => {
          window.dispatchEvent(new Event('beforeprint'));
          return document.querySelector('[data-codepad-suggestions]').style.display;
        });
        assert.equal(shown, 'none');
        await settled(page);
        assert.equal(await page.evaluate(() => window.view.completions.open), false);
        await page.close();
      });

      test('a scroll that goes past the end and comes back is left to the browser', async () => {
        const { page } = await open('', { items: words(30) });
        await page.keyboard.type('co');
        await opened(page);
        const wrote = await page.evaluate(async () => {
          const el = document.querySelector('[data-codepad-suggestions] [data-scroller]');
          const wrote = [];
          let at = -25;
          // Safari gives values outside the range while the list bounces.
          Object.defineProperty(el, 'scrollTop', {
            configurable: true,
            get: () => at,
            set: (value) => wrote.push(value),
          });
          for (at of [-25, -10, 900, 0]) {
            el.dispatchEvent(new Event('scroll'));
            await window.codepad.frames(2);
          }
          delete el.scrollTop;
          return wrote;
        });
        assert.deepEqual(wrote, []);
        assert.equal((await listOf(page)).rows[0].label, 'co0000');
        await page.close();
      });

      test('with display none nothing is added to the page, to the textarea or to the listeners', async () => {
        const added = async (display) => {
          const { page } = await open('', { items: words(3), completions: { display } });
          const before = await page.evaluate(() => {
            const ta = document.querySelector('#a textarea');
            window.view.setOptions({
              completions: { ...window.view.o.completions, enabled: false },
            });
            return [document.querySelectorAll('*').length, ta.getAttributeNames().join()];
          });
          await page.evaluate((display) => {
            window.added = [];
            for (const target of [document, window, window.visualViewport]) {
              const add = target.addEventListener.bind(target);
              target.addEventListener = (type, ...rest) => {
                window.added.push(type);
                return add(type, ...rest);
              };
            }
            window.app = window.codepad.complete(window.view, {
              display,
              builtIn: false,
              provider: () => [{ label: 'cola' }, { label: 'cone' }],
            });
          }, display);
          await page.keyboard.type('co');
          await page.waitForFunction(() => window.app.events.at(-1)?.items.length === 2);
          await settled(page);
          const after = await page.evaluate(() => [
            document.querySelectorAll('*').length,
            document.querySelector('#a textarea').getAttributeNames().join(),
          ]);
          const types = await page.evaluate(() => [...new Set(window.added)].sort());
          await page.close();
          return { elements: after[0] - before[0], names: after[1] === before[1], types };
        };
        const none = await added('none');
        // The text of the typed letters has an element of its own.
        assert.ok(none.elements <= 1, String(none.elements));
        assert.equal(none.names, true);
        assert.deepEqual(none.types, ['dragend', 'mousedown', 'mouseup', 'scroll']);
        const popup = await added('popup');
        assert.ok(popup.elements > 5 && !popup.names && popup.types.includes('resize'));
      });
    });

    describe('screen readers', () => {
      const attributes = (page) =>
        page.evaluate(() => {
          const ta = document.querySelector('#a textarea');
          return Object.fromEntries(
            ta
              .getAttributeNames()
              .filter((name) => name.startsWith('aria') || name === 'role')
              .map((name) => [name, ta.getAttribute(name)]),
          );
        });

      test('the textarea names the open list and its highlighted row, and nothing after', async () => {
        const { page } = await open('', {
          items: [{ label: 'connect', kind: 'function', detail: 'net' }, ...words(30)],
        });
        await page.keyboard.type('co');
        await opened(page);
        const during = await attributes(page);
        assert.deepEqual(
          { ...during, 'aria-controls': '', 'aria-activedescendant': '' },
          {
            'aria-autocomplete': 'list',
            'aria-haspopup': 'listbox',
            'aria-controls': '',
            'aria-activedescendant': '',
          },
        );
        const roles = () =>
          page.evaluate(() => {
            const ta = document.querySelector('#a textarea');
            const list = document.getElementById(ta.getAttribute('aria-controls'));
            const row = document.getElementById(ta.getAttribute('aria-activedescendant'));
            return {
              list: [list?.getAttribute('role'), list?.getAttribute('aria-label')],
              row: row && [
                row.getAttribute('role'),
                row.getAttribute('aria-label'),
                row.getAttribute('aria-selected'),
                row.getAttribute('aria-posinset'),
                row.getAttribute('aria-setsize'),
              ],
            };
          });
        assert.deepEqual(await roles(), {
          list: ['listbox', '31 suggestions'],
          row: ['option', 'co0000', 'true', '1', '31'],
        });
        await page.keyboard.press('ArrowUp');
        await settled(page);
        assert.deepEqual((await roles()).row, [
          'option',
          'connect, function, net',
          'true',
          '31',
          '31',
        ]);
        // A row scrolled out of the page is named by nothing.
        await page.evaluate(() => {
          document.querySelector('[data-codepad-suggestions] [data-scroller]').scrollTop = 0;
        });
        await settled(page);
        assert.equal((await attributes(page))['aria-activedescendant'], undefined);
        await dismiss(page);
        assert.deepEqual(await attributes(page), { 'aria-autocomplete': 'list' });
        await page.close();
      });

      test('a list says its count once, and a row when a key moves to it', async () => {
        const { page } = await open('', {
          items: [{ label: 'cola', kind: 'constant' }, { label: 'cone' }, { label: 'copy' }],
        });
        await page.evaluate(() => {
          window.said = [];
          const status = document.querySelector('#a [role="status"]');
          window.live = status.getAttribute('aria-live');
          new MutationObserver(() => {
            if (status.textContent) window.said.push(status.textContent);
          }).observe(status, { childList: true, characterData: true, subtree: true });
        });
        const said = () => page.evaluate(() => window.said.splice(0));
        assert.equal(await page.evaluate(() => window.live), 'polite');
        await page.keyboard.type('co');
        const { rows } = await opened(page);
        assert.deepEqual(await said(), ['3 suggestions']);
        await page.keyboard.type('n');
        await settled(page);
        await page.keyboard.press('Backspace');
        await settled(page);
        assert.deepEqual(await said(), []);
        await page.keyboard.press('ArrowDown');
        await settled(page);
        await page.keyboard.press('ArrowUp');
        await settled(page);
        assert.deepEqual(await said(), ['cone', 'cola, constant']);
        await page.mouse.move(rows[2].text.left, rows[2].text.top + 4);
        await page.mouse.move(rows[2].text.left + 3, rows[2].text.top + 4);
        await settled(page);
        assert.equal((await listOf(page)).selected, 'copy');
        assert.deepEqual(await said(), []);
        await dismiss(page);
        await page.keyboard.type(' co');
        await opened(page);
        assert.deepEqual(await said(), ['3 suggestions']);
        // A keyboard can put in a space and the next word at once, which leaves no frame without a list.
        await page.evaluate(() => {
          window.view.setOptions({
            completions: { ...window.view.o.completions, builtIn: true, provider: false },
          });
          window.view.setText('cola cone copy co', false);
          window.view.apply(() => window.view.core.setSelection(17, 17));
          window.view.typeText('n');
        });
        await opened(page);
        await said();
        await page.evaluate(() => window.view.typeText(' con'));
        await opened(page);
        assert.equal((await said()).length, 1);
        await page.close();
      });

      test("a row says the app's word for its kind, and the new one when it changes", async () => {
        const { page } = await open('', {
          items: [{ label: 'cola', kind: 'function', detail: 'net' }, { label: 'cone' }],
          completions: { labels: { kinds: { function: 'fonction', text: 'nom' } } },
        });
        await page.keyboard.type('co');
        await opened(page);
        const names = () =>
          page.evaluate(() =>
            [...document.querySelectorAll('[role="option"]')].map((el) =>
              el.getAttribute('aria-label'),
            ),
          );
        assert.deepEqual(await names(), ['cola, fonction, net', 'cone, nom']);
        await page.evaluate(() => {
          const { completions } = window.view.o;
          const labels = { ...completions.labels, kinds: ['Funktion'] };
          window.view.setOptions({ completions: { ...completions, labels } });
        });
        await settled(page);
        assert.deepEqual(await names(), ['cola, Funktion, net', 'cone']);
        await page.close();
      });
    });

    describe('motion', () => {
      // The motions that run now: what moves, for how long, and the properties.
      const running = (page) =>
        page.evaluate(() =>
          document.getAnimations().flatMap((a) => {
            const el = a.effect.target;
            if (!el.closest('[data-codepad-suggestions]')) return [];
            const keys = a.effect.getKeyframes().flatMap((k) => Object.keys(k));
            const own = ['offset', 'computedOffset', 'easing', 'composite'];
            return [
              {
                part: ['panel', 'highlight'].find((k) => k in el.dataset) ?? 'list',
                ms: a.effect.getTiming().duration,
                moves: [...new Set(keys)].filter((k) => !own.includes(k)).sort(),
              },
            ];
          }),
        );
      const frame = (page, act) =>
        page.evaluate(async (act) => {
          // biome-ignore lint/security/noGlobalEval: a step of a test runs in the page.
          eval(`(${act})`)();
          await window.codepad.frames(1);
        }, act.toString());
      const key = (page, name) =>
        page.evaluate(async (name) => {
          const ta = document.querySelector('#a textarea');
          const event = { key: name, code: name, bubbles: true, cancelable: true };
          ta.dispatchEvent(new KeyboardEvent('keydown', event));
          await window.codepad.frames(1);
        }, name);

      test('the popup fades in from the word, filters without a motion and fades out', async () => {
        const { page } = await open('let x = ', { items: words(30), motion: true });
        await page.keyboard.type('c');
        await frame(page, () => window.view.typeText('o'));
        await page.waitForFunction(() => document.querySelector('[role="option"]'));
        assert.deepEqual(await running(page), [
          { part: 'list', ms: 120, moves: ['opacity', 'transform'] },
        ]);
        const origin = await page.evaluate(() => {
          const host = document.querySelector('[data-codepad-suggestions]').firstElementChild;
          for (const a of host.getAnimations()) a.finish();
          const [x, y] = host.style.transformOrigin.split(' ').map(Number.parseFloat);
          return [host.getBoundingClientRect().left + x, y];
        });
        const word = await letterAt(page, 8);
        near(origin[0], word.left, 'where it grows from and the word');
        assert.equal(origin[1], 0);
        await settled(page);
        await frame(page, () => window.view.typeText('0'));
        assert.deepEqual(await running(page), []);
        await frame(page, () => window.view.hideCompletions());
        assert.deepEqual(await running(page), [
          { part: 'list', ms: 80, moves: ['opacity', 'transform'] },
        ]);
        await closed(page);
        await page.close();
      });

      test('a list that opens while the last one fades is not taken away by the end of that fade', async () => {
        const { page } = await open('', { items: words(30), motion: true });
        await page.keyboard.type('co');
        await opened(page);
        await page.evaluate(async () => {
          window.view.hideCompletions();
          await window.codepad.frames(2);
          window.view.showCompletions();
        });
        await opened(page);
        // Longer than both motions.
        await page.waitForTimeout(250);
        assert.equal((await listOf(page)).rows.length, 8);
        const opacity = await page.evaluate(
          () => getComputedStyle(document.querySelector('[data-codepad-suggestions] > *')).opacity,
        );
        assert.equal(opacity, '1');
        await page.close();
      });

      test('the highlight glides to the next row, and jumps when it wraps, scrolls or gets other items', async () => {
        const { page } = await open('', { items: words(20), motion: true });
        await page.keyboard.type('co');
        await opened(page);
        await page.waitForTimeout(150);
        await key(page, 'ArrowDown');
        assert.deepEqual(await running(page), [
          { part: 'highlight', ms: 90, moves: ['transform'] },
        ]);
        // The names of the row are in their colors at once.
        assert.equal((await listOf(page)).selected, 'co0001');
        await page.waitForTimeout(120);
        await key(page, 'ArrowUp');
        await page.waitForTimeout(120);
        await key(page, 'ArrowUp');
        assert.deepEqual(await running(page), []);
        assert.equal((await listOf(page)).selected, 'co0019');
        await key(page, 'PageUp');
        await key(page, 'PageUp');
        assert.deepEqual(await running(page), []);
        await key(page, 'ArrowDown');
        await frame(page, () => window.view.typeText('0'));
        assert.deepEqual(await running(page), []);
        await page.close();
      });

      test('with less motion asked for, nothing moves', async () => {
        const { page } = await open('', { items: words(20) });
        await page.keyboard.type('co');
        await opened(page);
        await page.evaluate(() => {
          window.ran = 0;
          const { animate } = Element.prototype;
          Element.prototype.animate = function (...args) {
            window.ran++;
            return animate.apply(this, args);
          };
        });
        await key(page, 'ArrowDown');
        assert.deepEqual(await running(page), []);
        await frame(page, () => window.view.hideCompletions());
        assert.equal(await listOf(page), null);
        await page.keyboard.type(' co');
        await opened(page);
        assert.equal(await page.evaluate(() => window.ran), 0);
        await page.close();
      });
    });

    describe('the strip', () => {
      // A phone whose keyboard leaves the top 400 of 700, with a strip open for co.
      async function strip(options = {}, letters = 'co') {
        const opts = {
          items: words(30),
          page: phone,
          layout: phoneLayout,
          ...options,
          completions: { display: 'auto', ...options.completions },
        };
        const at = await open(options.text ?? '', opts);
        await setKeyboard(at.page, 400);
        await tapKeys(at.page, letters);
        if (letters === 'co') await opened(at.page);
        return at;
      }

      test('with a keyboard on the screen the list is a strip of chips on top of it', async () => {
        const { page } = await strip({
          items: [
            { label: 'connect', kind: 'function' },
            { label: 'go', filterText: 'co' },
            { label: 'copy' },
          ],
        });
        const list = await listOf(page);
        assert.equal(list.kind, 'strip');
        assert.deepEqual(
          [list.box.left, list.box.top, list.box.right, list.box.bottom],
          [0, 358, 390, 400],
        );
        const boxes = list.rows.map((row) => row.box);
        assert.equal(boxes[0].left, 10);
        for (const [i, box] of boxes.entries()) {
          assert.deepEqual([box.top, box.height], [363, 32]);
          assert.ok(box.width >= 44, String(box.width));
          if (i > 0) near(box.left - boxes[i - 1].right, 6, 'between two chips', 0.01);
        }
        // A chip of a plain name has no mark in front.
        const badges = await page.evaluate(() =>
          [...document.querySelectorAll('[role="option"]')].map(
            (el) => el.querySelector('[data-badge]')?.offsetWidth ?? 0,
          ),
        );
        assert.deepEqual(badges.toSorted(), [0, 0, 20]);
        await page.close();
      });

      test('it has no highlight, Tab takes its first chip, the arrows move the caret and Enter is a new line', async () => {
        const { page } = await strip({ text: 'x\n', listens: true });
        assert.equal((await listOf(page)).selected, null);
        await page.evaluate(() => window.view.selectCompletion(1));
        await settled(page);
        assert.equal((await listOf(page)).selected, null);
        await page.keyboard.press('Tab');
        assert.equal(await textOf(page), 'x\nco0000');
        await tapKeys(page, ' co');
        await opened(page);
        await page.keyboard.press('Enter');
        assert.equal(await textOf(page), 'x\nco0000 co\n');
        await tapKeys(page, 'co');
        await opened(page);
        await page.keyboard.press('ArrowUp');
        assert.equal(await page.evaluate(() => window.view.core.selection.head), 4);
        await page.close();
      });

      test('keyboardOffset leaves room for the bar of the app under it', async () => {
        const { page } = await strip({ keyboardOffset: 50 });
        const { box } = await listOf(page);
        assert.deepEqual([box.top, box.bottom], [308, 350]);
        await page.close();
      });

      test('without a keyboard strip sits at the bottom of the window, and auto is a popup', async () => {
        for (const [display, kind] of [
          ['strip', 'strip'],
          ['auto', 'popup'],
        ]) {
          const { page } = await open('', { items: words(9), completions: { display } });
          await page.keyboard.type('co');
          const list = await opened(page);
          assert.equal(list.kind, kind);
          const height = await page.evaluate(() => document.documentElement.clientHeight);
          if (kind === 'strip') assert.equal(list.box.bottom, height);
          await page.close();
        }
      });

      test('popup stays a popup on a phone, inside what the keyboard leaves free', async () => {
        const { page } = await strip({ text: 'x\n'.repeat(15), completions: { display: 'popup' } });
        const list = await listOf(page);
        assert.equal(list.kind, 'popup');
        assert.equal(list.rows[0].box.height, 40);
        assert.ok(list.box.bottom <= 392 && list.box.top >= 0, JSON.stringify(list.box));
        await page.close();
      });

      test('a pinch zoom, a bar of shortcuts and a floating keyboard bring no strip', async () => {
        for (const [platform, height, scale] of [
          ['iPhone', 350, 2],
          ['iPad', 640, 1],
          ['iPad', 700, 1],
        ]) {
          const { page } = await open('', {
            items: words(9),
            completions: { display: 'auto' },
            page: phone,
            platform,
            layout: phoneLayout,
          });
          await page.evaluate((scale) => {
            Object.defineProperty(window.visualViewport, 'scale', { get: () => scale });
          }, scale);
          await setKeyboard(page, height);
          await page.keyboard.type('co');
          assert.equal((await opened(page)).kind, 'popup', `${platform} ${height}`);
          await page.close();
        }
      });

      test('a page that shrinks its window for the keyboard gets the strip too, a window made smaller by hand does not', async () => {
        for (const [screen, kind] of [
          [true, 'strip'],
          [false, 'popup'],
        ]) {
          const { page } = await open('', {
            items: words(9),
            completions: { display: 'auto' },
            page: phone,
            layout: phoneLayout,
          });
          await page.setViewportSize({ width: 390, height: 400 });
          await settled(page);
          if (screen) await tapKeys(page, 'co');
          else await page.keyboard.type('co');
          const list = await opened(page);
          assert.equal(list.kind, kind);
          const height = await page.evaluate(() => document.documentElement.clientHeight);
          if (screen) assert.equal(list.box.bottom, height);
          await page.close();
        }
      });

      test('an iPad whose window a person makes lower gets no strip for it', async () => {
        const { page } = await open('', {
          items: words(9),
          completions: { display: 'auto' },
          page: phone,
          platform: 'iPad',
          layout: phoneLayout,
        });
        await page.setViewportSize({ width: 390, height: 500 });
        await settled(page);
        await page.keyboard.type('co');
        assert.equal((await opened(page)).kind, 'popup');
        await page.close();
      });

      test('a strip that stands without a keyboard keeps the typed line free too', async () => {
        const inPage = () => {
          const host = document.getElementById('a');
          document.getElementById('b').remove();
          document.getElementById('c').style.height = '600px';
          host.style.cssText = 'width:auto;height:auto;';
        };
        for (const [scrollEnabled, layout] of [
          [true, phoneLayout],
          [false, inPage],
        ]) {
          const { page } = await open('x\n'.repeat(60), {
            items: words(9),
            completions: { display: 'strip' },
            // Without touch, or the editor counts on a keyboard that covers nothing.
            page: { viewport: phone.viewport },
            layout,
            scrollEnabled,
            avoidKeyboard: true,
            keyboardOffset: 10,
          });
          await page.keyboard.press('ArrowUp');
          await settled(page);
          const mode = `scrollEnabled ${scrollEnabled}`;
          const first = await caretBottom(page);
          assert.ok(first <= 648.5, `${mode}: ${first}`);
          await page.keyboard.type('co');
          const list = await opened(page);
          assert.equal(list.box.top, 648, mode);
          assert.equal(await caretBottom(page), first, mode);
          await page.close();
        }
      });

      test('a click on the last line selects nothing though the room of a strip moves the text after it', async () => {
        const lines = Array.from({ length: 80 }, (_, i) => `line ${i} some text here`).join('\n');
        const layouts = [
          () => {
            document.getElementById('a').style.cssText = 'width:600px;height:600px;';
            document.getElementById('b').remove();
          },
          () => {
            document.getElementById('a').style.cssText = 'width:600px;height:auto;';
            document.getElementById('b').remove();
            document.getElementById('c').style.height = '500px';
          },
        ];
        for (const [mode, layout] of layouts.entries())
          for (const [how, clicks] of [
            ['a click', 1],
            ['a double click', 2],
            ['a click with no release', 0],
          ]) {
            const { page } = await open(lines, {
              at: 0,
              items: words(6),
              completions: { display: 'strip' },
              avoidKeyboard: true,
              scrollEnabled: mode === 0,
              layout,
              page: { viewport: { width: 800, height: 600 } },
            });
            const where = `${how}, ${mode === 0 ? 'its own scroll' : 'the page scrolls'}`;
            const scrolled = () =>
              page.evaluate(
                () =>
                  window.view.layout.scrollY + (window.view.o.scrollEnabled ? 0 : window.scrollY),
              );
            await page.evaluate(() => window.view.blur());
            await settled(page);
            const [x, y] = [120, 588];
            const word = await page.evaluate(
              ([x, y]) => {
                const { core } = window.view;
                const span = core.wordAt(window.view.offsetAt(x, y));
                return core.text(span.start, span.end);
              },
              [x, y],
            );
            const before = await scrolled();
            await page.mouse.move(x, y);
            // The button comes up where the page does not hear it.
            if (clicks === 0)
              await page.evaluate(() => {
                const quiet = (e) => e.stopImmediatePropagation();
                for (const type of ['pointerup', 'lostpointercapture', 'mouseup'])
                  window.addEventListener(type, quiet, { capture: true });
              });
            for (let i = 1; i <= Math.max(clicks, 1); i++) {
              await page.mouse.down({ clickCount: i });
              await settled(page);
              await page.mouse.move(x + (i % 2), y);
              await settled(page);
              assert.equal(await scrolled(), before, `${where}: it moved under the button`);
              if (clicks === 0) {
                await page.mouse.up();
                await page.mouse.move(x + 3, y);
              } else await page.mouse.up({ clickCount: i });
              await settled(page);
            }
            const selected = await page.evaluate(() => {
              const { anchor, head } = window.view.core.selection;
              return window.view.core.text(Math.min(anchor, head), Math.max(anchor, head));
            });
            assert.equal(selected, clicks === 2 ? word : '', where);
            // The caret stands above the strip in the end.
            await page
              .waitForFunction(() => {
                const { view } = window;
                const line = view.core.lineAt(view.core.selection.head);
                const row = document
                  .querySelector(`#a [data-line="${line}"]`)
                  ?.getBoundingClientRect();
                return row && row.top + view.layout.rowHeight <= 558.5;
              })
              .catch(() => assert.fail(`${where}: the caret stays under the strip`));
            await page.close();
          }
      });

      // The bottom of the caret's line on the page.
      const caretBottom = (page) =>
        page.evaluate(() => {
          const { view } = window;
          const line = view.core.lineAt(view.core.selection.head);
          const row = document.querySelector(`#a [data-line="${line}"]`).getBoundingClientRect();
          return row.top + view.layout.rowHeight;
        });

      test('a letter right after a click is above the strip in its own frame, whatever it comes from', async () => {
        const lines = Array.from({ length: 80 }, (_, i) => `line ${i} some text here`).join('\n');
        const inPage = () => {
          document.getElementById('a').style.cssText = 'width:600px;height:auto;';
          document.getElementById('b').remove();
          document.getElementById('c').style.height = '500px';
        };
        const full = () => {
          document.getElementById('a').style.cssText = 'width:600px;height:600px;';
          document.getElementById('b').remove();
        };
        for (const [scrollEnabled, layout] of [
          [true, full],
          [false, inPage],
        ])
          for (const from of ['a key', 'a text with no key', 'the app']) {
            const { page } = await open(lines, {
              at: 0,
              items: words(6),
              completions: { display: 'strip' },
              avoidKeyboard: true,
              scrollEnabled,
              layout,
              page: { viewport: { width: 800, height: 600 } },
            });
            await page.evaluate(() => window.view.blur());
            await settled(page);
            // The wait for a second click would be over long after this test.
            await page.evaluate(() => {
              const { setTimeout } = window;
              window.setTimeout = (run, ms, ...rest) =>
                setTimeout(run, ms === 300 ? 60000 : ms, ...rest);
            });
            await page.mouse.click(120, 588);
            await settled(page);
            const where = `${from}, scrollEnabled ${scrollEnabled}`;
            assert.ok((await caretBottom(page)) > 558.5, `${where}: the click moved the text`);
            if (from === 'a key') await page.keyboard.type('x');
            else if (from === 'the app') await page.evaluate(() => window.view.typeText('x'));
            else await tapKeys(page, 'x');
            await settled(page, 2);
            const bottom = await caretBottom(page);
            assert.ok(bottom <= 558.5, `${where}: the line ends at ${bottom}`);
            await page.close();
          }
      });

      test('a finger whose end the page never hears of does not keep the typed line under the strip', async () => {
        const lines = Array.from({ length: 80 }, (_, i) => `line ${i} some text here`).join('\n');
        for (const next of ['the text', 'the page beside it']) {
          const { page } = await open(lines, {
            items: words(6),
            completions: { display: 'auto' },
            page: phone,
            layout: phoneLayout,
            avoidKeyboard: true,
          });
          const touch = (events) =>
            page.evaluate((events) => {
              for (const [type, pointerId, isPrimary, on] of events) {
                const init = { pointerId, isPrimary, pointerType: 'touch', bubbles: true };
                const target =
                  on === 'the text' ? document.querySelector('#a [data-line]') : document.body;
                target.dispatchEvent(
                  new PointerEvent(type, { ...init, clientX: 100, clientY: 100 }),
                );
              }
            }, events);
          // Two fingers, of which only the first one is heard to lift.
          await touch([
            ['pointerdown', 11, true, 'the text'],
            ['pointerdown', 12, false, 'the text'],
            ['pointerup', 11, true, 'the text'],
          ]);
          await settled(page);
          // A new touch, which a browser calls the first one only when no other finger is down.
          await touch([
            ['pointerdown', 13, true, next],
            ['pointerup', 13, true, next],
          ]);
          await page.evaluate((at) => {
            window.view.focus();
            window.view.apply(() => window.view.core.setSelection(at, at));
            window.view.revealSelection();
          }, lines.length);
          await setKeyboard(page, 400);
          await tapKeys(page, ' co');
          const { box } = await opened(page);
          const bottom = await caretBottom(page);
          assert.ok(
            bottom <= box.top + 0.5,
            `${next}: the line ends at ${bottom}, the strip starts at ${box.top}`,
          );
          await page.close();
        }
      });

      test('avoidKeyboard keeps the caret above the strip before it comes, so a letter scrolls nothing', async () => {
        const inPage = () => {
          const host = document.getElementById('a');
          const box = document.createElement('div');
          box.style.cssText = 'height:700px;overflow:auto;';
          document.getElementById('b').remove();
          host.replaceWith(box);
          host.style.cssText = 'width:390px;';
          box.append(host);
        };
        for (const [scrollEnabled, layout] of [
          [true, phoneLayout],
          [false, inPage],
        ])
          for (const [display, bottom] of [
            ['auto', 358],
            ['popup', 400],
          ]) {
            const { page } = await open('x\n'.repeat(60), {
              items: words(9),
              completions: { display },
              page: phone,
              layout,
              scrollEnabled,
              avoidKeyboard: true,
              at: 50,
            });
            // The page counts a keyboard only after a touch.
            await page.evaluate(() => {
              window.view.touchMode = true;
            });
            await setKeyboard(page, 400);
            const row = await caretBottom(page);
            const mode = `${display}, scrollEnabled ${scrollEnabled}`;
            assert.ok(row <= bottom + 0.5 && row > bottom - 25, `${mode}: ${row}`);
            await tapKeys(page, 'co');
            await opened(page);
            assert.equal(await caretBottom(page), row, mode);
            if (display === 'auto') assert.equal((await listOf(page)).box.top, 358);
            await page.close();
          }
      });

      test('it stays between two words, and leaves at once after Escape and with the keyboard', async () => {
        const { page } = await strip();
        await tapKeys(page, ' ');
        await page.waitForTimeout(250);
        const between = await listOf(page);
        assert.equal(between?.kind, 'strip');
        await tapKeys(page, 'co');
        await page.waitForTimeout(450);
        assert.equal((await listOf(page)).rows[0].label, 'co0000');
        await tapKeys(page, ' ');
        await closed(page);
        await tapKeys(page, 'co');
        await opened(page);
        await dismiss(page);
        await settled(page);
        assert.equal(await listOf(page), null);
        await tapKeys(page, ' co');
        await opened(page);
        assert.notEqual(await listOf(page), null);
        await setKeyboard(page, null);
        assert.equal(await listOf(page), null);
        await page.close();
      });

      test('its chips scroll sideways, go back to the start with other items, and fade where more follow', async () => {
        const { page } = await strip({ items: words(5000) });
        const first = await listOf(page);
        assert.ok(first.made < 40, String(first.made));
        const mask = () =>
          page.evaluate(() => {
            const el = document.querySelector('[data-codepad-suggestions] [data-scroller]');
            const { maskImage, webkitMaskImage } = getComputedStyle(el);
            const [left, right] = (maskImage || webkitMaskImage)
              .match(/rgba?\([^)]*\)/g)
              .filter((_, i, all) => i === 0 || i === all.length - 1)
              .map((color) => color === 'rgba(0, 0, 0, 0)');
            return [left, right];
          });
        assert.deepEqual(await mask(), [false, true]);
        const scrollTo = async (left) => {
          await page.evaluate((left) => {
            document.querySelector('[data-codepad-suggestions] [data-scroller]').scrollLeft = left;
          }, left);
          await settled(page);
        };
        await scrollTo(3000);
        const later = await listOf(page);
        assert.ok(later.rows[0].index > 20 && later.made < 40, JSON.stringify(later.made));
        assert.ok(later.rows.at(-1).box.right > 300);
        assert.deepEqual(await mask(), [true, true]);
        for (let i = 0; i < 60; i++) await scrollTo(1e7);
        const end = await listOf(page);
        assert.equal(end.rows.at(-1).label, 'co4999');
        assert.deepEqual(await mask(), [true, false]);
        await tapKeys(page, '4');
        await settled(page);
        const next = await listOf(page);
        assert.equal(next.rows[0].label, 'co4000');
        assert.equal(next.rows[0].box.left, 10);
        await page.close();
      });

      test('long chips keep their width and their gaps where the next ones are laid out', async () => {
        const { page } = await strip({
          items: Array.from({ length: 500 }, (_, i) => ({
            label: `co${i}${'longName'.repeat(9)}`,
          })),
        });
        // The end of the first hundred is near, then in view.
        for (const left of [36000, 37400]) {
          await page.evaluate((left) => {
            document.querySelector('[data-codepad-suggestions] [data-scroller]').scrollLeft = left;
          }, left);
          await settled(page);
          const chips = await page.evaluate(() =>
            [...document.querySelectorAll('[data-suggestion]')]
              .map((el) => [Number(el.dataset.suggestion), el.getBoundingClientRect()])
              .sort(([a], [b]) => a - b)
              .map(([index, { left, right }]) => [index, left, right]),
          );
          for (const [i, [index, start, end]] of chips.entries()) {
            const where = `at ${left}, chip ${index}`;
            near(end - start, 370, `${where}, its width`);
            if (i > 0) near(start - chips[i - 1][2], 6, `${where}, the gap before it`);
          }
        }
        await page.close();
      });

      test('it slides in over 160 ms, and a new list in the 600 ms takes its place without a motion', async () => {
        const { page } = await strip({ motion: true }, 'c');
        await page.evaluate(() => {
          window.slides = [];
          const { animate } = Element.prototype;
          Element.prototype.animate = function (frames, timing) {
            window.slides.push([this.dataset.panel !== undefined, timing.duration]);
            return animate.call(this, frames, timing);
          };
        });
        await tapKeys(page, 'o');
        await opened(page);
        await tapKeys(page, ' ');
        await page.waitForFunction(() => window.view.suggestionsView.phase === 'staying');
        await tapKeys(page, 'co');
        await opened(page);
        assert.deepEqual(await page.evaluate(() => window.slides), [[true, 160]]);
        await tapKeys(page, ' ');
        await closed(page);
        assert.deepEqual(await page.evaluate(() => window.slides), [
          [true, 160],
          [true, 160],
        ]);
        await page.close();
      });
    });

    describe('placeholders', () => {
      const loop = {
        label: 'fori',
        insertText: `for (\${1:i} = 0; $1 < \${2:count}; $1++) {\n\t$0\n}`,
        snippet: true,
      };
      const LOOP = 'for (i = 0; i < count; i++) {\n    \n}';
      // An editor in which loop, or another item, was just taken with Tab.
      async function accepted(text = '', options = {}, item = loop) {
        const at = await open(text, {
          listens: true,
          ...options,
          items: options.items ?? [item],
        });
        await at.page.keyboard.type('fo');
        await opened(at.page);
        await at.page.keyboard.press('Tab');
        await settled(at.page);
        return at;
      }
      const selected = (page) =>
        page.evaluate(() => {
          const { anchor, head } = window.view.core.selection;
          return window.view.core.text(Math.min(anchor, head), Math.max(anchor, head));
        });
      const caretOf = (page) => page.evaluate(() => window.view.core.selection.head);
      const active = (page) => page.evaluate(() => window.view.snippet.active);
      const told = (page) => page.evaluate(() => window.app.snippets.splice(0));
      // The boxes from the first row on: their edges, and which of the two parts they have.
      const boxesOf = (page) =>
        page.evaluate(() =>
          [...document.querySelectorAll('#a [data-stop]')]
            .map((el) => {
              const { left, top, right, bottom } = el.getBoundingClientRect();
              const { backgroundColor, borderTopWidth } = getComputedStyle(el);
              return {
                left,
                top,
                right,
                bottom,
                fill: backgroundColor !== 'rgba(0, 0, 0, 0)',
                line: borderTopWidth === '1px',
              };
            })
            .sort((a, b) => a.top - b.top || a.left - b.left),
        );

      test('Tab goes through them, Shift and Tab back, typing replaces one with its copies, and Tab indents again after the last', async () => {
        const { page, errors } = await accepted();
        assert.equal(await textOf(page), LOOP);
        assert.equal(await selected(page), 'i');
        await page.keyboard.type('row');
        await settled(page);
        assert.equal(
          await textOf(page),
          'for (row = 0; row < count; row++) {\n    \n}',
          'the copies',
        );
        await page.keyboard.press('Tab');
        assert.equal(await selected(page), 'count');
        await page.keyboard.press('Shift+Tab');
        assert.equal(await selected(page), 'row');
        // Used up on the first one too, where it would take indentation away.
        await page.keyboard.press('Shift+Tab');
        assert.equal(await selected(page), 'row');
        await page.keyboard.press('Tab');
        await page.keyboard.press('Tab');
        assert.equal(await caretOf(page), 40);
        assert.equal(await active(page), false);
        await page.keyboard.press('Tab');
        assert.equal(await textOf(page), 'for (row = 0; row < count; row++) {\n        \n}');
        assert.ok(await page.evaluate(() => window.view.focused));
        assert.deepEqual(errors, []);
        await page.close();
      });

      test('without the flag the text goes in to the letter', async () => {
        const { page } = await accepted('', {}, { ...loop, snippet: undefined });
        assert.equal(await textOf(page), loop.insertText);
        assert.equal(await active(page), false);
        assert.deepEqual(await told(page), []);
        await page.close();
      });

      test('a list that opens in one takes Tab and Escape first, and both stay in the editor', async () => {
        const { page } = await accepted('', {
          items: [loop, { label: 'index' }, { label: 'infinite' }],
        });
        await page.evaluate(() => {
          window.outside = [];
          for (const type of ['keydown', 'keyup'])
            document.addEventListener(type, (e) => window.outside.push(`${type} ${e.key}`));
        });
        const outside = (key) =>
          page.evaluate(
            (key) => window.outside.splice(0).filter((what) => what.endsWith(key)),
            key,
          );
        await page.keyboard.type('in');
        await opened(page);
        await page.keyboard.press('Tab');
        assert.match(await textOf(page), /^for \(index = 0; index < /);
        assert.equal(await active(page), true);
        await page.keyboard.press('Tab');
        assert.equal(await selected(page), 'count');
        await page.keyboard.type('in');
        await opened(page);
        await page.keyboard.press('Escape');
        await closed(page);
        assert.equal(await active(page), true);
        await page.keyboard.press('Escape');
        const text = await textOf(page);
        assert.equal(await active(page), false);
        assert.match(text, /< in;/);
        assert.deepEqual([await outside('Tab'), await outside('Escape')], [[], []]);
        // The next one is for the screen around the editor.
        await page.keyboard.press('Escape');
        assert.deepEqual(await outside('Escape'), ['keydown Escape', 'keyup Escape']);
        assert.equal(await textOf(page), text);
        await page.close();
      });

      test('Escape leaves the text, the selection and the dialog around the editor', async () => {
        const { page } = await accepted('', {
          layout: () => {
            const dialog = document.createElement('dialog');
            document.body.append(dialog);
            dialog.append(document.getElementById('a'));
            dialog.showModal();
          },
        });
        const isOpen = () => page.evaluate(() => document.querySelector('dialog').open);
        await page.keyboard.press('Escape');
        await settled(page);
        assert.deepEqual(
          [await active(page), await textOf(page), await selected(page), await isOpen()],
          [false, LOOP, 'i', true],
        );
        await page.keyboard.press('Escape');
        await settled(page);
        assert.equal(await isOpen(), false);
        await page.close();
      });

      test('a tab from the keys of the app is text', async () => {
        const { page } = await accepted();
        await page.evaluate(() => window.view.typeText('\t'));
        assert.match(await textOf(page), /^for \(\t = 0; \t < /);
        assert.equal(await active(page), true);
        await page.close();
      });

      test('the app hears once a frame where it is, and null once at the end', async () => {
        const { page } = await accepted();
        const at = (start, end, hasPrevious, last) => ({
          range: { start, end },
          hasPrevious,
          last,
        });
        assert.deepEqual(await told(page), [at(5, 6, false, false)]);
        await page.evaluate(async () => {
          for (const letter of 'row') window.view.typeText(letter);
          await window.codepad.frames(3);
        });
        assert.deepEqual(await told(page), [at(5, 8, false, false)]);
        await page.evaluate(async () => {
          window.view.setOptions({ fontSize: 15 });
          await window.codepad.frames(3);
        });
        assert.deepEqual(await told(page), []);
        await page.keyboard.press('Tab');
        await settled(page);
        assert.deepEqual(await told(page), [at(20, 25, true, true)]);
        await page.keyboard.press('Tab');
        await settled(page);
        await page.keyboard.type('x');
        await settled(page);
        assert.deepEqual(await told(page), [null]);
        await page.close();
      });

      test('the focus that leaves, read only, another document, no completions and an undo of the accept end it', async () => {
        const ends = {
          blur: () => window.view.blur(),
          'read only': () => window.view.setOptions({ readOnly: true }),
          'another document': () => window.view.setText('let x\n', false),
          'no completions': () =>
            window.view.setOptions({
              completions: { ...window.view.o.completions, enabled: false },
            }),
          undo: () => window.view.apply(() => window.view.core.undo()),
          'the editor goes away': () => window.view.destroy(),
        };
        for (const [what, end] of Object.entries(ends)) {
          const { page } = await accepted();
          await told(page);
          await page.evaluate(end);
          await settled(page);
          assert.equal(await active(page), false, what);
          assert.deepEqual(await told(page), [null], what);
          assert.deepEqual(await boxesOf(page), [], what);
          await page.close();
        }
      });

      test('another window in front and another way to draw the list do not end it', async () => {
        const { page } = await accepted();
        await page.evaluate(async () => {
          // The textarea loses the focus with its window and stays the active element.
          document.querySelector('#a textarea').dispatchEvent(new FocusEvent('blur'));
          await window.codepad.frames(2);
          window.view.setOptions({
            completions: { ...window.view.o.completions, display: 'none' },
          });
        });
        await settled(page);
        assert.equal(await active(page), true);
        await page.close();
      });

      test('the buttons of an app move it and give the focus back, and say when there is none', async () => {
        const { page } = await accepted();
        await page.evaluate(() => {
          window.moves = [];
          for (const [id, forward] of [
            ['next', true],
            ['back', false],
          ]) {
            const button = document.createElement('button');
            button.id = id;
            button.textContent = id;
            button.onclick = () => window.moves.push(window.view.moveStop(forward));
            document.body.append(button);
          }
        });
        await page.click('#next');
        await settled(page);
        assert.equal(await selected(page), 'count');
        assert.ok(await page.evaluate(() => window.view.focused));
        await page.click('#back');
        assert.equal(await selected(page), 'i');
        await page.click('#next');
        await page.click('#next');
        await page.click('#next');
        assert.deepEqual(await page.evaluate(() => window.moves), [true, true, true, true, false]);
        assert.equal(await textOf(page), LOOP);
        await page.close();
      });

      if (engine === chromium)
        test('a word the keyboard composes in a copy goes into the one in front when it ends, by a tap elsewhere or the chip or Tab of the app', async () => {
          const item = {
            label: 'fn',
            filterText: 'fo',
            insertText: `f(\${1:aa}, $1, \${2:b}); // and a note`,
            snippet: true,
          };
          const ways = {
            // The place of a letter as it is drawn, before the word goes into the other copy.
            tap: async (page) => {
              const { left, top } = await letterAt(page, 21);
              await page.mouse.click(left + 1, top + 10);
              return 21 + 3;
            },
            move: async (page) => {
              await page.evaluate(() => window.view.moveStop(true));
              return 17;
            },
            'the selection of the app': async (page) => {
              await page.evaluate(() =>
                window.view.apply((at) => window.view.core.setSelection(at(21), at(21))),
              );
              return 21 + 3;
            },
            'the end of the word': async (_page, cdp) => {
              await cdp.send('Input.insertText', { text: 'count' });
              return 14;
            },
          };
          for (const [how, end] of Object.entries(ways)) {
            const { page, errors } = await accepted('', {}, item);
            const cdp = await page.context().newCDPSession(page);
            await page.evaluate(() => {
              window.changes = [];
              window.view.setOptions({ onChange: (change) => window.changes.push(change) });
              window.view.apply(() => window.view.core.setSelection(6, 8));
            });
            for (const text of ['c', 'cou', 'count'])
              await cdp.send('Input.imeSetComposition', {
                text,
                selectionStart: text.length,
                selectionEnd: text.length,
              });
            await settled(page);
            assert.equal(await textOf(page), 'f(aa, count, b); // and a note', how);
            const caret = await end(page, cdp);
            await settled(page);
            const text = 'f(count, count, b); // and a note';
            assert.equal(await textOf(page), text, how);
            const drawn = await page.evaluate(
              () => document.querySelector('#a [data-line="0"]').textContent,
            );
            assert.equal(drawn, text, `${how}: what is drawn`);
            assert.equal(await caretOf(page), caret, `${how}: the caret`);
            // The changes the app got make the same text.
            const made = await page.evaluate(() =>
              window.changes.reduce(
                (text, { start, removedLength, inserted }) =>
                  text.slice(0, start) + inserted + text.slice(start + removedLength),
                'f(aa, aa, b); // and a note',
              ),
            );
            assert.equal(made, text, `${how}: the changes`);
            assert.deepEqual(errors, []);
            await page.close();
          }
        });

      // Above what the textarea holds, so the browser sees no change and goes on composing.
      if (engine === chromium)
        test('a composition goes on in its place after a click at its end or an edit of the app, with its copy far above', async () => {
          const lines = '() {\n  one;\n  two;\n  three;\n  return ';
          const far = {
            label: 'fo',
            insertText: `function \${1:aa}${lines}$1;\n}`,
            snippet: true,
          };
          const ways = {
            'a click': async (page, caret) => {
              const behind = await letterAt(page, caret);
              await page.mouse.click(behind.left + 1, behind.top + 8);
              return '';
            },
            'an edit of the app': async (page) => {
              await page.evaluate(() =>
                window.view.apply(() => window.view.core.replace(0, 0, '/**/ ')),
              );
              return '/**/ ';
            },
          };
          for (const [how, act] of Object.entries(ways)) {
            const { page, errors } = await accepted('', {}, far);
            const cdp = await page.context().newCDPSession(page);
            const compose = (text) =>
              cdp.send('Input.imeSetComposition', {
                text,
                selectionStart: text.length,
                selectionEnd: text.length,
              });
            const at = `function aa${lines}`.length;
            await page.evaluate((at) => {
              window.view.apply(() => window.view.core.setSelection(at, at + 2));
            }, at);
            for (const text of ['c', 'co']) await compose(text);
            await settled(page);
            const front = await act(page, at + 2);
            await settled(page);
            const upToCaret = () =>
              page.evaluate(() => {
                const { core } = window.view;
                const ta = document.querySelector('#a textarea');
                const shown = ta.value.slice(0, ta.selectionStart);
                return [core.text(0, core.selection.head), shown].map(
                  (text) => text.split('return ')[1],
                );
              });
            for (const text of ['cou', 'count', 'counts']) {
              await compose(text);
              await settled(page);
              assert.deepEqual(await upToCaret(), [text, text], how);
            }
            await cdp.send('Input.insertText', { text: 'counts' });
            await page.keyboard.type('Q');
            await settled(page);
            assert.equal(await textOf(page), `${front}function countsQ${lines}countsQ;\n}`, how);
            assert.deepEqual(errors, []);
            await page.close();
          }
        });

      test('a tap into another box makes that one the current one, and a finger that holds a word in one does not end it', async () => {
        const { page } = await accepted('', { page: phone, layout: phoneLayout });
        await told(page);
        const copy = await letterAt(page, 12);
        await page.touchscreen.tap(copy.left + 2, copy.top + 10);
        await settled(page);
        assert.deepEqual(
          (await told(page)).map(({ range }) => range),
          [{ start: 12, end: 13 }],
        );
        const { left, top } = await letterAt(page, 17);
        const touch = (type) =>
          page.evaluate(
            ([type, x, y]) => {
              const init = { pointerId: 7, pointerType: 'touch', isPrimary: true, bubbles: true };
              document
                .elementFromPoint(x, y)
                .dispatchEvent(new PointerEvent(type, { ...init, clientX: x, clientY: y }));
            },
            [type, left + 2, top + 10],
          );
        await touch('pointerdown');
        await page.waitForFunction(() => window.view.pointer.holdsTouch);
        // As Chrome does while the finger is down.
        await page.evaluate(() => document.querySelector('#a textarea').blur());
        await settled(page);
        await touch('pointerup');
        await settled(page);
        assert.deepEqual([await selected(page), await active(page)], ['count', true]);
        assert.ok(await page.evaluate(() => window.view.focused));
        // A tap beside all of them ends it.
        const plain = await letterAt(page, 1);
        await page.touchscreen.tap(plain.left + 2, plain.top + 10);
        await settled(page);
        assert.equal(await active(page), false);
        assert.equal((await told(page)).at(-1), null);
        await page.close();
      });

      if (engine === chromium)
        test('a word the keyboard composes in the first one is in the copies at each letter, and typing goes on behind it', async () => {
          const { page, errors } = await accepted();
          const cdp = await page.context().newCDPSession(page);
          for (const text of ['r', 'ro', 'row']) {
            await cdp.send('Input.imeSetComposition', {
              text,
              selectionStart: text.length,
              selectionEnd: text.length,
            });
            await settled(page, 2);
            assert.equal(await textOf(page), LOOP.replaceAll(/\bi\b/g, text));
          }
          await cdp.send('Input.insertText', { text: 'row' });
          await cdp.send('Input.insertText', { text: 's' });
          await settled(page);
          const text = LOOP.replaceAll(/\bi\b/g, 'rows');
          assert.equal(await textOf(page), text);
          const drawn = await page.evaluate(
            () => document.querySelector('#a [data-line="0"]').textContent,
          );
          assert.equal(drawn, text.split('\n')[0]);
          assert.equal(await caretOf(page), 9);
          await page.keyboard.press('Tab');
          assert.equal(await selected(page), 'count');
          assert.deepEqual(errors, []);
          await page.close();
        });

      // A composition as the browser reports it, in the textarea of the editor. end: with what comes at its end.
      const composeByEvents = (page, texts, late) =>
        page.evaluate(
          ([texts, late]) => {
            const ta = document.querySelector('#a textarea');
            const start = ta.selectionStart;
            const tail = ta.value.slice(ta.selectionEnd);
            const put = (text, type, isComposing) => {
              const init = { inputType: type, data: text, isComposing, bubbles: true };
              ta.dispatchEvent(new InputEvent('beforeinput', init));
              ta.value = ta.value.slice(0, start) + text + tail;
              ta.setSelectionRange(start + text.length, start + text.length);
              ta.dispatchEvent(new InputEvent('input', init));
            };
            ta.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
            for (const text of texts) put(text, 'insertCompositionText', true);
            ta.dispatchEvent(new CompositionEvent('compositionend', { data: texts.at(-1) }));
            if (late !== undefined) put(late, 'insertText', false);
          },
          [texts, late],
        );
      // Its second part follows the first, in front of it.
      const twice = {
        label: 'fn',
        filterText: 'fo',
        insertText: `f(\${1:aa}, $1, \${2:b}); // and a note\nsomething longer below`,
        snippet: true,
      };
      // The second of the two is selected.
      async function inCopy(options = {}) {
        const at = await accepted('', options, twice);
        await at.page.evaluate(() => {
          window.changes = [];
          window.view.setOptions({ onChange: (change) => window.changes.push(change) });
          window.view.apply(() => window.view.core.setSelection(6, 8));
        });
        return at;
      }
      const firstLine = async (page) => (await textOf(page)).split('\n')[0];

      test('the last text of a composition counts also when the browser sends it after the end, in a copy too', async () => {
        const { page, errors } = await inCopy();
        await composeByEvents(page, ['하', '한'], '하');
        await settled(page);
        assert.equal(await firstLine(page), 'f(하, 하, b); // and a note');
        assert.equal(await caretOf(page), 6);
        const shown = await page.evaluate(() => {
          const ta = document.querySelector('#a textarea');
          return [ta.value.split('\n')[0], ta.selectionStart];
        });
        assert.deepEqual(shown, ['f(하, 하, b); // and a note', 6]);
        await page.evaluate(() => window.view.apply(() => window.view.core.undo()));
        assert.equal(await firstLine(page), 'f(aa, aa, b); // and a note');
        assert.deepEqual(errors, []);
        await page.close();
      });

      test('a cut and an arrow of the app right after a composition in a copy mean the text as it was', async () => {
        const cut = await inCopy();
        const taken = await cut.page.evaluate(() => {
          const ta = document.querySelector('#a textarea');
          const init = { inputType: 'insertCompositionText', data: 'count', isComposing: true };
          ta.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
          ta.dispatchEvent(new InputEvent('beforeinput', init));
          ta.setRangeText('count', 6, 8, 'end');
          ta.dispatchEvent(new InputEvent('input', init));
          ta.dispatchEvent(new CompositionEvent('compositionend', { data: 'count' }));
          // In the same turn, before the copy in front has it.
          window.view.core.setSelection(6, 11);
          const clipboardData = new DataTransfer();
          ta.dispatchEvent(new ClipboardEvent('cut', { clipboardData, cancelable: true }));
          return clipboardData.getData('text/plain');
        });
        await settled(cut.page);
        assert.equal(await firstLine(cut.page), 'f(, , b); // and a note');
        assert.equal(taken, 'count');
        await cut.page.close();
        const { page } = await inCopy();
        const place = await page.evaluate(() => {
          const ta = document.querySelector('#a textarea');
          const init = { inputType: 'insertCompositionText', data: 'count', isComposing: true };
          ta.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
          ta.dispatchEvent(new InputEvent('beforeinput', init));
          ta.setRangeText('count', 6, 8, 'end');
          ta.dispatchEvent(new InputEvent('input', init));
          const { view } = window;
          view.moveCaret('down', false);
          return view.core.offsetToPosition(view.core.selection.head);
        });
        assert.equal(await firstLine(page), 'f(count, count, b); // and a note');
        assert.deepEqual(place, { line: 1, column: 11 });
        await page.close();
      });

      test('an editor that goes away in the middle of a composition tells the app of its copies', async () => {
        const { page, errors } = await inCopy();
        const rebuilt = await page.evaluate(() => {
          const { view } = window;
          let text = view.core.text();
          view.setOptions({
            onChange: (c) => {
              text = text.slice(0, c.start) + c.inserted + text.slice(c.start + c.removedLength);
            },
          });
          const ta = document.querySelector('#a textarea');
          const init = { inputType: 'insertCompositionText', data: 'count', isComposing: true };
          ta.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
          ta.dispatchEvent(new InputEvent('beforeinput', init));
          ta.setRangeText('count', 6, 8, 'end');
          ta.dispatchEvent(new InputEvent('input', init));
          view.destroy();
          return text.split('\n')[0];
        });
        assert.equal(rebuilt, 'f(count, count, b); // and a note');
        assert.deepEqual(errors, []);
        await page.close();
      });

      test('a window that loses the focus in the middle of a composition still writes its copies', async () => {
        const { page } = await inCopy();
        await page.evaluate(() => {
          const ta = document.querySelector('#a textarea');
          const init = { inputType: 'insertCompositionText', data: 'count', isComposing: true };
          ta.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
          ta.dispatchEvent(new InputEvent('beforeinput', init));
          ta.setRangeText('count', 6, 8, 'end');
          ta.dispatchEvent(new InputEvent('input', init));
          // It stays the active element, so nothing else ends the composition.
          ta.dispatchEvent(new FocusEvent('blur'));
        });
        await settled(page);
        const text = 'f(count, count, b); // and a note';
        assert.equal(await firstLine(page), text);
        assert.equal(await active(page), true);
        const shown = await page.evaluate(() => [
          document.querySelector('#a [data-line="0"]').textContent,
          document.querySelector('#a textarea').value.split('\n')[0],
          window.changes.length,
        ]);
        assert.deepEqual(shown, [text, text, 2]);
        await page.close();
      });

      test('a drag right after a composition in a copy selects what it goes over, by letters, words and after a long press', async () => {
        const text = 'f(count, count, b); // and a note';
        // Presses at one letter and goes on to another before the page draws again, or after.
        const ways = {
          'letters, at once': { from: 26, to: 29, detail: 1, wanted: 'not' },
          'letters, later': { from: 26, to: 29, detail: 1, wait: true, wanted: 'not' },
          words: { from: 27, to: 21, detail: 2, wait: true, wanted: 'and a note' },
          'a long press': { from: 27, to: 21, touch: true, wait: true, wanted: 'and a note' },
        };
        for (const [how, { from, to, detail, touch, wait, wanted }] of Object.entries(ways)) {
          const { page } = await inCopy();
          await page.evaluate(() => {
            const ta = document.querySelector('#a textarea');
            const init = { inputType: 'insertCompositionText', data: 'count', isComposing: true };
            ta.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
            ta.dispatchEvent(new InputEvent('beforeinput', init));
            ta.setRangeText('count', 6, 8, 'end');
            ta.dispatchEvent(new InputEvent('input', init));
          });
          await settled(page);
          const a = await letterAt(page, from);
          const b = await letterAt(page, to);
          // The letters after the copy are 3 further on once it is in.
          const moved = { x: b.left + 1, y: b.top + 10 };
          await page.evaluate(
            async ([x, y, to, detail, touch, wait]) => {
              const target = document.querySelector('#a [data-line="0"]');
              const common = { bubbles: true, cancelable: true, isPrimary: true, pointerId: 5 };
              const send = (type, x, y, buttons = 1) => {
                const init = { ...common, clientX: x, clientY: y, buttons, detail };
                const Kind = type.startsWith('pointer') ? PointerEvent : MouseEvent;
                target.dispatchEvent(
                  new Kind(type, { ...init, pointerType: touch ? 'touch' : 'mouse' }),
                );
              };
              const { view, codepad } = window;
              send('pointerdown', x, y);
              if (!touch) send('mousedown', x, y);
              else await codepad.until(() => view.pointer.holdsTouch);
              if (wait) await codepad.frames(3);
              // Where the letter is that the pointer goes to, on the page as it is drawn by then.
              const range = document.createRange();
              const walker = document.createTreeWalker(
                document.querySelector('#a [data-line="0"]'),
                NodeFilter.SHOW_TEXT,
              );
              let column = to + 3;
              let node = walker.nextNode();
              while (column >= node.data.length) {
                column -= node.data.length;
                node = walker.nextNode();
              }
              range.setStart(node, column);
              range.setEnd(node, column + 1);
              const { left } = range.getBoundingClientRect();
              send('pointermove', left + 1, y);
              send('pointerup', left + 1, y, 0);
            },
            [a.left + 1, moved.y, to, detail, !!touch, !!wait],
          );
          await settled(page);
          assert.equal(await firstLine(page), text, how);
          assert.equal(await selected(page), wanted, how);
          await page.close();
        }
      });

      test('a held Escape does one thing and goes no further until it comes up', async () => {
        for (const first of ['a list', 'a snippet']) {
          const { page } = await accepted('', {
            items: [loop, { label: 'index' }],
            layout: () => {
              const dialog = document.createElement('dialog');
              document.body.append(dialog);
              dialog.append(document.getElementById('a'));
              dialog.showModal();
              window.outside = [];
              for (const type of ['keydown', 'keyup'])
                document.addEventListener(type, (e) => window.outside.push(`${type} ${e.key}`));
            },
          });
          const outside = () =>
            page.evaluate(() => window.outside.splice(0).filter((what) => /Escape/.test(what)));
          const isOpen = () => page.evaluate(() => document.querySelector('dialog').open);
          if (first === 'a list') {
            await page.keyboard.type('in');
            await opened(page);
          }
          for (let i = 0; i < 4; i++) await page.keyboard.down('Escape');
          // Another key that comes up is not the one that is held.
          await page.keyboard.press('Shift');
          await page.evaluate(() => {
            const init = { key: 'Escape', repeat: true, bubbles: true, cancelable: true };
            document.querySelector('#a textarea').dispatchEvent(new KeyboardEvent('keydown', init));
          });
          await settled(page);
          // The list was one thing, so the snippet goes on.
          assert.equal(await active(page), first === 'a list', first);
          await page.keyboard.up('Escape');
          assert.deepEqual([await outside(), await isOpen()], [[], true], first);
          await page.keyboard.press('Escape');
          if (first === 'a list') await page.keyboard.press('Escape');
          await settled(page);
          assert.equal(await isOpen(), false, first);
          await page.close();
        }
      });

      test('an arrow that is held goes on through the list, and a held Tab takes one item and indents nothing', async () => {
        const { page } = await open('', { items: words(6) });
        await page.keyboard.type('co');
        await opened(page);
        for (let i = 0; i < 3; i++) await page.keyboard.down('ArrowDown');
        await settled(page);
        assert.equal((await listOf(page)).selected, 'co0003');
        await page.keyboard.up('ArrowDown');
        for (let i = 0; i < 3; i++) await page.keyboard.down('Tab');
        await page.keyboard.up('Tab');
        assert.equal(await textOf(page), 'co0003');
        await page.keyboard.press('Tab');
        assert.equal(await textOf(page), 'co0003    ');
        await page.close();
        // A list that opens under the key that is held gives nothing to it.
        const again = await open('', { items: words(6) });
        await again.page.keyboard.type('co');
        await opened(again.page);
        await again.page.keyboard.down('Tab');
        await again.page.evaluate(() => {
          window.view.typeText(' ');
          window.view.showCompletions();
        });
        await opened(again.page);
        await again.page.keyboard.down('Tab');
        assert.equal(await textOf(again.page), 'co0000 ');
        await again.page.keyboard.up('Tab');
        await again.page.keyboard.press('Tab');
        assert.equal(await textOf(again.page), 'co0000 co0000');
        await again.page.close();
      });

      test('Enter in one with copies keeps the colors of every line, in the frame before the next parse', async () => {
        const item = {
          label: 'foreach',
          insertText: `let y = g(\${1:x}, 0); const a = g($1, $1);\nconst \${2:b} = g($1, 1);\nreturn 1;`,
          snippet: true,
        };
        const { page } = await accepted('const z = 1;\n', { language: 'javascript' }, item);
        await page.waitForFunction(() => window.view.core.snapshot !== 0);
        await settled(page, 10);
        // The letters with their colors, whatever line they are on, but for what Enter replaces.
        const shown = () =>
          page.evaluate(() =>
            [...document.querySelectorAll('#a [data-line]')]
              .sort((a, b) => a.dataset.line - b.dataset.line)
              .flatMap((el) =>
                [...el.childNodes].flatMap((node) => {
                  const { color } = getComputedStyle(node.nodeType === 1 ? node : el);
                  return [...node.textContent.replaceAll(/[\sx]/g, '')].map((c) => `${c} ${color}`);
                }),
              ),
          );
        const before = await shown();
        assert.ok(new Set(before.map((one) => one.slice(2))).size > 3, `${before}`);
        const lines = await page.evaluate(async () => {
          // No parse comes for these frames.
          const { m } = window.view;
          const pump = m._cpw_pump;
          m._cpw_pump = () => 1;
          window.view.typeText('\n');
          await window.codepad.frames(1);
          window.view.typeText('\n');
          await window.codepad.frames(1);
          m._cpw_pump = pump;
          return window.view.core.lineCount;
        });
        // Two more for each of the four.
        assert.equal(lines, 12);
        assert.deepEqual(await shown(), before);
        await page.close();
      });

      test('the lines keep their colors for up to 256 changes of one key, and are made again for more', async () => {
        for (const [copies, kept] of [
          [255, true],
          [256, false],
        ]) {
          const item = {
            label: 'foreach',
            insertText: `let \${1:x} = 1;\n${'[$1];\n'.repeat(copies)}`,
            snippet: true,
          };
          const { page } = await accepted('', { language: 'javascript' }, item);
          await page.waitForFunction(() => window.view.core.snapshot !== 0);
          await settled(page, 10);
          const there = await page.evaluate(() => {
            const line = document.querySelector('#a [data-line="3"]');
            window.view.typeText('q');
            return line.isConnected;
          });
          assert.equal(there, kept, `${copies} copies`);
          await page.close();
        }
      });

      test('an empty line in a placeholder has no box, and an empty placeholder has one in the color of the line', async () => {
        const { page } = await accepted(
          '',
          {},
          { label: 'fold', insertText: `\${1:one\n\ntwo} $2 \${3:c}$0`, snippet: true },
        );
        const boxes = await boxesOf(page);
        const tops = boxes.slice(0, 2).map(({ top }) => top);
        near(tops[1] - tops[0], 40, 'nothing on the line between', 0.01);
        assert.deepEqual(
          boxes.map(({ fill, line, left, right }) => [fill, line, Math.round(right - left) === 2]),
          [
            [true, true, false],
            [true, true, false],
            [false, true, true],
            [true, false, false],
            [false, true, true],
          ],
        );
        await page.close();
      });

      test('each has a box under its text and the selection, the current one and its copies with a line, in the frame of the text', async () => {
        const { page } = await accepted('x\n');
        const spots = async (starts, length) => {
          const out = [];
          for (const start of starts) {
            const first = await letterAt(page, start);
            const last = await letterAt(page, start + length - 1);
            const width = (last.left - first.left) / Math.max(1, length - 1);
            out.push({ left: first.left, right: last.left + width, top: first.top });
          }
          return out;
        };
        const check = async (length) => {
          const boxes = await boxesOf(page);
          // The first one, its two copies with the other between, and the end.
          assert.deepEqual(
            boxes.map(({ fill, line }) => [fill, line]),
            [
              [true, true],
              [true, true],
              [true, false],
              [true, true],
              [false, true],
            ],
          );
          const text = await textOf(page);
          const word = text.slice(7, 7 + length);
          const starts = [7, text.indexOf(`${word} <`), text.indexOf(`${word}++`)];
          for (const [i, spot] of (await spots(starts, length)).entries()) {
            const box = boxes[[0, 1, 3][i]];
            near(box.left, spot.left - 1, `the left of ${i}`, 1);
            // WebKit gives the place of a text in whole pixels.
            if (length > 1) near(box.right, spot.right + 1, `the right of ${i}`, 1.6);
            assert.ok(box.top >= spot.top && box.bottom <= spot.top + 20, JSON.stringify(box));
          }
          // The end is an empty one.
          near(boxes[4].right - boxes[4].left, 2, 'the width of an empty one', 0.01);
        };
        await check(1);
        await page.evaluate(async () => {
          window.view.typeText('r');
          window.view.typeText('ow');
          await window.codepad.frames(1);
        });
        await check(3);
        // What is drawn later is in front.
        const order = await page.evaluate(() => {
          const layer = document.querySelector('#a [data-stop]').parentElement.parentElement;
          const all = [...layer.parentElement.children];
          return [
            all.indexOf(layer) < all.indexOf(document.querySelector('#a [data-selection]')),
            all.indexOf(layer) < all.indexOf(document.querySelector('#a [data-line]')),
          ];
        });
        assert.deepEqual(order, [true, true]);
        await page.keyboard.press('Escape');
        await settled(page);
        assert.deepEqual(await boxesOf(page), []);
        await page.close();
      });

      test('a key that changes the copies too keeps the colors of every line, in the frame before the next parse', async () => {
        const item = {
          label: 'foreach',
          insertText: `let \${1:x} = 1; let y = $1;\nconst a = $1 + 1;\nconst \${2:b} = [$1, '$1'];`,
          snippet: true,
        };
        const { page } = await accepted('const z = 1;\n', { language: 'javascript' }, item);
        await page.waitForFunction(() => window.view.core.snapshot !== 0);
        await settled(page, 10);
        // The words of each line with their colors, as they are drawn.
        const shown = () =>
          page.evaluate(() =>
            [...document.querySelectorAll('#a [data-line]')]
              .sort((a, b) => a.dataset.line - b.dataset.line)
              .map((el) =>
                [...el.childNodes].flatMap((node) => {
                  const { color } = getComputedStyle(node.nodeType === 1 ? node : el);
                  return node.textContent
                    .split(/\s+/)
                    .filter(Boolean)
                    .map((word) => [word, color]);
                }),
              ),
          );
        const before = await shown();
        for (const line of before)
          assert.ok(new Set(line.map(([, color]) => color)).size > 1, JSON.stringify(line));
        const typed = await page.evaluate(async () => {
          // No parse comes for these frames.
          const { m } = window.view;
          const pump = m._cpw_pump;
          m._cpw_pump = () => 1;
          window.view.typeText('q');
          await window.codepad.frames(1);
          window.view.typeText('r');
          window.view.typeText('s');
          await window.codepad.frames(1);
          m._cpw_pump = pump;
          return window.view.urgent;
        });
        const after = await shown();
        assert.equal(typed, false);
        const renamed = (line) =>
          line.map(([text, color]) => [text.replaceAll(/\bx\b/g, 'qrs'), color]);
        assert.deepEqual(after, before.map(renamed));
        assert.equal(
          await textOf(page),
          "const z = 1;\nlet qrs = 1; let y = qrs;\nconst a = qrs + 1;\nconst b = [qrs, 'qrs'];",
        );
        await page.close();
      });

      test('a wrapped one has a box on each of its rows, inside the text area', async () => {
        const long = `${'word '.repeat(30)}end`;
        const { page } = await accepted(
          '',
          { softWrap: true },
          { label: 'fold', insertText: `f(\${1:${long}}, \${2:b})`, snippet: true },
        );
        const boxes = await boxesOf(page);
        const rows = boxes.slice(0, -2);
        assert.ok(rows.length >= 2, JSON.stringify(boxes));
        const area = await page.evaluate(() => {
          const { left, right } = document
            .querySelector('#a [data-line="0"]')
            .getBoundingClientRect();
          return { left, right };
        });
        for (const [i, row] of rows.entries()) {
          assert.ok(row.left >= area.left - 1 && row.right <= area.right + 1, JSON.stringify(row));
          if (i > 0) near(row.top - rows[i - 1].top, 20, 'one row under the other', 0.01);
        }
        const first = await letterAt(page, 2);
        const last = await letterAt(page, 1 + long.length);
        near(rows[0].left, first.left - 1, 'the start', 0.6);
        near(rows[0].top, first.top, 'the first row', 3);
        near(rows.at(-1).top, last.top, 'the last row', 3);
        await page.close();
      });

      test('Tab brings one that is out of view into it, in the editor and in a page that scrolls', async () => {
        const item = {
          label: 'form',
          insertText: `a(\${1:b});${'\n'.repeat(70)}c(\${2:d});`,
          snippet: true,
        };
        const inPage = () => {
          document.getElementById('a').style.height = 'auto';
          document.getElementById('b').remove();
        };
        for (const [scrollEnabled, layout] of [
          [true, () => {}],
          [false, inPage],
        ]) {
          const { page } = await accepted('', { scrollEnabled, layout, avoidKeyboard: true }, item);
          const where = `scrollEnabled ${scrollEnabled}`;
          const seen = (offset) =>
            page.evaluate(
              ([line, inside]) => {
                const box = document
                  .querySelector(`#a [data-line="${line}"]`)
                  ?.getBoundingClientRect();
                const bottom = inside ? 300 : window.innerHeight;
                return !!box && box.top >= -0.5 && box.bottom <= bottom + 0.5;
              },
              [offset, scrollEnabled],
            );
          assert.deepEqual([await seen(0), await seen(70)], [true, false], where);
          await page.keyboard.press('Tab');
          await settled(page, 8);
          assert.equal(await selected(page), 'd');
          assert.deepEqual([await seen(0), await seen(70)], [false, true], where);
          await page.keyboard.press('Shift+Tab');
          await settled(page, 8);
          assert.deepEqual([await seen(0), await seen(70)], [true, false], where);
          await page.close();
        }
      });

      test('the boxes follow a scroll, an edit above them and another font size', async () => {
        const { page } = await accepted('x\n'.repeat(4));
        const check = async (what) => {
          const start = (await textOf(page)).indexOf('for (') + 5;
          const box = (await boxesOf(page))[0];
          const letter = await letterAt(page, start);
          near(box.left, letter.left - 1, `${what}: left`, 0.6);
          near((box.top + box.bottom) / 2, (letter.top + letter.bottom) / 2, `${what}: middle`, 1);
        };
        await check('at first');
        await page.evaluate(async () => {
          window.view.apply(() => window.view.core.replace(0, 0, 'above\n'));
          await window.codepad.frames(1);
        });
        await check('a line above');
        await page.evaluate(async () => {
          window.view.setOptions({ fontSize: 20 });
          await window.codepad.frames(2);
        });
        await check('another size');
        await page.evaluate(async () => {
          document.querySelector('#a').style.height = '120px';
          await window.codepad.frames(3);
          document.querySelector('#a [data-scroller]').scrollTop = 30;
          await window.codepad.frames(2);
        });
        await check('scrolled');
        await page.close();
      });

      test('a key without a snippet asks the core nothing about one, and adds nothing to the page', async () => {
        const { page } = await open('let x = 1\n', { items: [loop] });
        const asked = await page.evaluate(async () => {
          const { m } = window.view;
          let calls = 0;
          for (const name of ['_cp_snippet_state', '_cp_snippet_ranges']) {
            const call = m[name];
            m[name] = (...args) => {
              calls++;
              return call(...args);
            };
          }
          const before = document.querySelectorAll('#a *').length;
          window.view.typeText('x');
          await window.codepad.frames(3);
          window.view.typeText('y');
          await window.codepad.frames(3);
          window.view.typeText('z');
          await window.codepad.frames(3);
          return [calls, document.querySelectorAll('#a *').length - before];
        });
        // The text of the new line has an element of its own.
        assert.equal(asked[0], 0);
        assert.ok(asked[1] <= 1, String(asked[1]));
        assert.equal(await page.evaluate(() => window.view.stopLayer), null);
        await page.close();
      });

      describe('the chip on the keyboard', () => {
        const middle = ({ left, top, right, bottom }) => [(left + right) / 2, (top + bottom) / 2];
        // The bar as a person sees it, null while none shows.
        const barOf = (page) =>
          page.evaluate(() => {
            const host = document.querySelector('[data-codepad-snippet]');
            // It can still keep the place of a finger that went down on it.
            if (!host?.firstElementChild.offsetHeight) return null;
            const plain = ({ left, top, right, bottom }) => ({ left, top, right, bottom });
            const chip = host.querySelector('[role="button"]');
            return {
              box: plain(host.firstElementChild.getBoundingClientRect()),
              chip: plain(chip.getBoundingClientRect()),
              text: chip.textContent,
            };
          });
        const tapChip = async (page) => {
          await page.touchscreen.tap(...middle((await barOf(page)).chip));
          await settled(page);
        };
        // A phone whose keyboard leaves the top 400 of 700, where a finger just took an item.
        async function tapped({ watch: watcher, ...options } = {}, item = loop) {
          const at = await open(options.text ?? '', {
            page: phone,
            layout: phoneLayout,
            listens: true,
            ...options,
            items: options.items ?? [item],
            completions: { display: 'auto', ...options.completions },
          });
          await setKeyboard(at.page, options.keyboard ?? 400);
          await tapKeys(at.page, 'fo');
          if (watcher) await at.page.evaluate(watcher);
          if (options.completions?.display === 'none') {
            await at.page.waitForFunction(() => window.app.events.at(-1)?.items.length);
            await at.page.evaluate(() => window.view.acceptCompletion(0));
          } else {
            const { rows } = await opened(at.page);
            await at.page.touchscreen.tap(...middle(rows[0].box));
          }
          await settled(at.page);
          return at;
        }

        test('it says Next, then Done, in the place of the strip, for each way the editor draws a list', async () => {
          for (const display of ['auto', 'strip', 'popup']) {
            const { page, errors } = await tapped({ completions: { display } });
            assert.deepEqual((await listOf(page))?.rows ?? [], [], display);
            const { box, chip, text } = await barOf(page);
            assert.equal(text, 'Next', display);
            assert.deepEqual(
              [box.left, box.top, box.right, box.bottom],
              [0, 358, 390, 400],
              display,
            );
            assert.deepEqual([chip.left, chip.top, chip.bottom], [10, 363, 395], display);
            assert.ok(chip.right - chip.left >= 44, display);
            const colors = await page.evaluate(() => {
              const probe = document.createElement('i');
              const { background, foreground, border } = window.view.o.popup;
              probe.style.cssText = `color:${foreground};background:${background};border:1px solid ${border}`;
              document.body.append(probe);
              const want = getComputedStyle(probe);
              const panel = getComputedStyle(
                document.querySelector('[data-codepad-snippet] [data-panel]'),
              );
              const chip = getComputedStyle(
                document.querySelector('[data-codepad-snippet] [role="button"]'),
              );
              return [
                [panel.backgroundColor, panel.borderTopColor, chip.color, chip.borderTopColor],
                [want.backgroundColor, want.borderTopColor, want.color, want.borderTopColor],
              ];
            });
            assert.deepEqual(colors[0], colors[1], display);
            await page.waitForTimeout(350);
            // A keyboard would go and come back with the focus.
            await page.evaluate(() => {
              window.blurs = 0;
              document.querySelector('#a textarea').addEventListener('blur', () => window.blurs++);
            });
            await tapChip(page);
            assert.equal(await selected(page), 'count', display);
            assert.equal((await barOf(page)).text, 'Done', display);
            await tapChip(page);
            assert.equal(await barOf(page), null, display);
            assert.equal(await textOf(page), LOOP, display);
            assert.deepEqual(
              [await caretOf(page), await page.evaluate(() => window.view.focused)],
              [LOOP.indexOf('\n}'), true],
              display,
            );
            assert.equal(await page.evaluate(() => window.blurs), 0, display);
            assert.deepEqual(errors, []);
            await page.close();
          }
        });

        test('an app that draws its own gets none, and keys or a keyboard that goes away need none', async () => {
          const none = await tapped({ completions: { display: 'none' } });
          assert.equal(await active(none.page), true);
          assert.equal(await barOf(none.page), null);
          await none.page.close();
          const { page } = await accepted('', { page: phone, layout: phoneLayout });
          assert.equal(await active(page), true);
          assert.equal(await barOf(page), null);
          await setKeyboard(page, 400);
          assert.equal((await barOf(page)).text, 'Next');
          await setKeyboard(page, null);
          assert.equal(await barOf(page), null);
          assert.equal(await active(page), true);
          await page.close();
        });

        test('each tap of a fast double tap moves, and the one after Done moves nothing in the text', async () => {
          const item = {
            label: 'four',
            insertText: `a(\${1:b}, \${2:c}, \${3:d});`,
            snippet: true,
          };
          const text = `\n${Array.from({ length: 60 }, (_, i) => `line ${i} some text here`).join('\n')}`;
          const { page } = await tapped({ text, at: 0, completions: { display: 'popup' } }, item);
          // Until the tap that took the item is no part of a double tap any more.
          await page.waitForTimeout(350);
          const spot = middle((await barOf(page)).chip);
          await page.touchscreen.tap(...spot);
          await page.touchscreen.tap(...spot);
          await settled(page);
          assert.equal(await selected(page), 'd');
          assert.equal((await barOf(page)).text, 'Done');
          await page.touchscreen.tap(...spot);
          const end = await caretOf(page);
          await page.waitForFunction(() => {
            const host = document.querySelector('[data-codepad-snippet]');
            return host.style.display === 'none';
          });
          await page.touchscreen.tap(...spot);
          await settled(page);
          assert.deepEqual([end, await caretOf(page)], [11, 11]);
          assert.ok(await page.evaluate(() => window.view.focused));
          await page.waitForTimeout(400);
          await page.touchscreen.tap(...spot);
          await settled(page);
          assert.notEqual(await caretOf(page), 11);
          await page.close();
        });

        test('the second half of a double tap on a chip of the list does not move on', async () => {
          const { page } = await open('', {
            page: phone,
            layout: phoneLayout,
            items: [loop],
            completions: { display: 'auto' },
          });
          await setKeyboard(page, 400);
          await tapKeys(page, 'fo');
          const { rows } = await opened(page);
          const spot = middle(rows[0].box);
          await page.touchscreen.tap(...spot);
          await settled(page, 2);
          await page.touchscreen.tap(...spot);
          await settled(page);
          assert.equal(await selected(page), 'i');
          await page.waitForTimeout(350);
          await tapChip(page);
          assert.equal(await selected(page), 'count');
          await page.close();
        });

        if (engine === chromium)
          test('a finger that went down on a chip of the list and lifts on this one moves nothing', async () => {
            const { page } = await tapped({ items: [loop, { label: 'index' }] });
            await tapKeys(page, 'in');
            const { rows } = await opened(page);
            const cdp = await page.context().newCDPSession(page);
            const touch = (type, touchPoints) =>
              cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
            const [x, y] = middle(rows[0].box);
            await touch('touchStart', [{ x, y }]);
            await page.evaluate(() => window.view.typeText('q'));
            await settled(page);
            assert.equal((await barOf(page)).text, 'Next');
            await touch('touchEnd', []);
            await settled(page);
            await page.waitForTimeout(100);
            assert.match(await textOf(page), /^for \(inq = 0;/);
            assert.equal(await caretOf(page), 8);
            await tapChip(page);
            assert.equal(await selected(page), 'count');
            await page.close();
          });

        // Counts the slides, and says for each frame what stands on the keyboard.
        const watch = () => {
          window.slides = [];
          const { animate } = Element.prototype;
          Element.prototype.animate = function (frames, timing) {
            if (this.dataset.panel !== undefined)
              window.slides.push([
                this.closest('[data-codepad-snippet]') ? 'bar' : 'list',
                timing.duration,
              ]);
            return animate.call(this, frames, timing);
          };
          window.stood = [];
          const look = () => {
            const shown = (name) => {
              const host = document.querySelector(`[${name}]`);
              return !!host && getComputedStyle(host).display !== 'none';
            };
            const now = [
              ...(shown('data-codepad-suggestions')
                ? [document.querySelector('[data-codepad-suggestions]').dataset.codepadSuggestions]
                : []),
              ...(shown('data-codepad-snippet') ? ['bar'] : []),
            ].join(' and ');
            if (now !== window.stood.at(-1)) window.stood.push(now);
            requestAnimationFrame(look);
          };
          requestAnimationFrame(look);
        };
        const stood = (page) =>
          page.evaluate(() => [window.stood.splice(0), window.slides.splice(0)]);

        // Waits until what stands there is the last of that many, as a busy machine draws late.
        const stands = (page, last, count) =>
          page.waitForFunction(
            ([last, count]) => window.stood.length >= count && window.stood.at(-1) === last,
            [last, count],
          );

        test('a list that opens and closes takes its place and gives it back without a slide or a gap', async () => {
          const items = [loop, { label: 'index' }, { label: 'infinite' }];
          const { page } = await tapped({ items, motion: true, watch });
          await stands(page, 'bar', 3);
          await page.waitForTimeout(250);
          // The strip was there, so the chip does not slide in.
          assert.deepEqual(await stood(page), [['', 'strip', 'bar'], [['list', 160]]]);
          await tapKeys(page, 'in');
          await opened(page);
          await page.keyboard.press('Escape');
          await stands(page, 'bar', 3);
          await page.waitForTimeout(250);
          assert.deepEqual(await stood(page), [['bar', 'strip', 'bar'], []]);
          await tapChip(page);
          await tapChip(page);
          await stands(page, '', 2);
          await page.waitForTimeout(100);
          assert.deepEqual(await stood(page), [['bar', ''], [['bar', 160]]]);
          await page.close();
        });

        test('a popup with more rows than fit leaves it free', async () => {
          const items = [loop, ...words(8).map(({ label }) => ({ label: `in${label}` }))];
          for (const lines of [8, 9, 10, 12]) {
            const { page } = await tapped({
              items,
              text: '\n'.repeat(lines),
              completions: { display: 'popup' },
            });
            await tapKeys(page, 'in');
            const list = await opened(page);
            const { box, chip } = await barOf(page);
            assert.ok(list.box.bottom <= box.top, `${lines} ${list.box.bottom} ${box.top}`);
            await page.touchscreen.tap(...middle(chip));
            await settled(page);
            assert.equal((await barOf(page))?.text, 'Done', String(lines));
            await page.close();
          }
        });

        test('with popup it slides in, and stays under a list that opens', async () => {
          const items = [loop, { label: 'index' }, { label: 'infinite' }];
          const { page } = await tapped({
            items,
            motion: true,
            watch,
            completions: { display: 'popup' },
          });
          await page.waitForTimeout(250);
          const [first, slides] = await stood(page);
          assert.deepEqual(slides, [['bar', 160]]);
          assert.equal(first.at(-1), 'bar');
          await tapKeys(page, 'in');
          const list = await opened(page);
          assert.equal(list.kind, 'popup');
          assert.ok(list.box.bottom <= (await barOf(page)).box.top, JSON.stringify(list.box));
          await page.keyboard.press('Escape');
          await page.waitForTimeout(250);
          assert.deepEqual(await stood(page), [['bar', 'popup and bar', 'bar'], []]);
          await page.close();
        });

        test('the room for it is free from the frame of the accept on, so the text moves once', async () => {
          const inPage = () => {
            const host = document.getElementById('a');
            const box = document.createElement('div');
            box.style.cssText = 'height:700px;overflow:auto;';
            box.id = 'box';
            document.getElementById('b').remove();
            host.replaceWith(box);
            host.style.cssText = 'width:390px;';
            box.append(host);
          };
          // Where the text was in each frame.
          const watchScroll = () => {
            window.view.touchMode = true;
            window.tops = [];
            const look = () => {
              const line = document.querySelector('#a [data-line]');
              const top = Math.round(line.getBoundingClientRect().top - line.dataset.line * 20);
              if (top !== window.tops.at(-1)) window.tops.push(top);
              requestAnimationFrame(look);
            };
            requestAnimationFrame(look);
          };
          for (const [scrollEnabled, layout] of [
            [true, phoneLayout],
            [false, inPage],
          ]) {
            const { page } = await open('x\n'.repeat(60), {
              items: [loop],
              completions: { display: 'popup' },
              page: phone,
              layout,
              scrollEnabled,
              avoidKeyboard: true,
              at: 50,
            });
            await page.evaluate(() => {
              window.view.touchMode = true;
            });
            await setKeyboard(page, 400);
            await tapKeys(page, 'fo');
            const { rows } = await opened(page);
            await page.evaluate(watchScroll);
            await settled(page);
            await page.touchscreen.tap(...middle(rows[0].box));
            await page.waitForFunction(() => document.querySelector('[data-codepad-snippet]'));
            await settled(page, 12);
            const where = `scrollEnabled ${scrollEnabled}`;
            const bottom = await page.evaluate(() => {
              const line = window.view.core.lineAt(window.view.core.selection.head);
              return document.querySelector(`#a [data-line="${line}"]`).getBoundingClientRect()
                .bottom;
            });
            assert.equal((await barOf(page)).box.top, 358, where);
            assert.ok(bottom <= 358.5 && bottom > 320, `${where}: ${bottom}`);
            const tops = await page.evaluate(() => window.tops);
            assert.equal(tops.length, 2, `${where}: ${tops}`);
            await page.close();
          }
        });

        test('it has the texts of the app, and a screen reader that clicks it moves on', async () => {
          const { page } = await tapped({
            completions: { labels: { next: 'Suivant', done: 'Terminé' } },
          });
          const chip = page.getByRole('button', { name: 'Suivant', exact: true });
          assert.equal(await chip.count(), 1);
          // With no pointer, so nothing of it can be a part of a double tap.
          await chip.evaluate((el) => el.click());
          await settled(page);
          assert.equal(await selected(page), 'count');
          const last = page.getByRole('button', { name: 'Terminé', exact: true });
          await last.evaluate((el) => el.click());
          await settled(page);
          assert.equal(await active(page), false);
          const names = await page.evaluate(() =>
            document
              .querySelector('#a textarea')
              .getAttributeNames()
              .filter((name) => name.startsWith('aria')),
          );
          assert.deepEqual(names, ['aria-autocomplete']);
          assert.equal(
            await page.evaluate(() => document.querySelector('#a [role="status"]').textContent),
            '',
          );
          await page.close();
        });

        test('in a dialog a press on it stays there, and rules of the page change nothing in it', async () => {
          const plain = await tapped();
          const before = await barOf(plain.page);
          await plain.page.close();
          const { page } = await tapped({
            layout: () => {
              const dialog = document.createElement('div');
              dialog.setAttribute('role', 'dialog');
              dialog.setAttribute('aria-modal', 'true');
              Object.assign(document.getElementById('a').style, {
                width: '390px',
                height: '700px',
              });
              document.getElementById('b').remove();
              dialog.append(document.getElementById('a'));
              document.body.append(dialog);
              window.heard = [];
              for (const type of ['pointerdown', 'mousedown', 'touchstart', 'click'])
                document.addEventListener(type, () => window.heard.push(type));
            },
          });
          await page.addStyleTag({
            content: HOSTILE.replaceAll('data-codepad-suggestions', 'data-codepad-snippet'),
          });
          await settled(page);
          assert.deepEqual(await barOf(page), before);
          assert.ok(
            await page.evaluate(
              () => !!document.querySelector('[data-codepad-snippet]').closest('[aria-modal]'),
            ),
          );
          await page.evaluate(() => window.heard.splice(0));
          await page.waitForTimeout(350);
          await tapChip(page);
          assert.equal(await selected(page), 'count');
          assert.deepEqual(await page.evaluate(() => window.heard), []);
          await page.close();
        });

        // A button of the page behind the bar, and how often it was pressed.
        const overButton = () => {
          Object.assign(document.getElementById('a').style, { width: '390px', height: '300px' });
          document.getElementById('b').remove();
          const button = document.createElement('button');
          button.style.cssText = 'position:fixed;left:0;top:340px;width:390px;height:360px;';
          window.hits = 0;
          button.onclick = () => window.hits++;
          document.body.append(button);
        };
        const hits = (page) => page.evaluate(() => window.hits);
        const one = { label: 'four', insertText: `a(\${1:b});`, snippet: true };
        const LINES = `\n${Array.from({ length: 60 }, (_, i) => `line ${i} some text here`).join('\n')}`;
        const gone = (page) =>
          page.waitForFunction(
            () => document.querySelector('[data-codepad-snippet]').style.display === 'none',
          );

        test('the second tap of Done presses nothing of the page behind the bar, and a later one does', async () => {
          const { page } = await tapped(
            { layout: overButton, completions: { display: 'popup' } },
            one,
          );
          await page.waitForTimeout(350);
          const spot = middle((await barOf(page)).chip);
          await page.touchscreen.tap(...spot);
          await gone(page);
          await page.touchscreen.tap(spot[0] + 15, spot[1] + 10);
          await page.waitForTimeout(60);
          assert.equal(await hits(page), 0);
          // Longer than a click takes to come after that tap.
          await page.waitForTimeout(500);
          await page.touchscreen.tap(...spot);
          await page.waitForTimeout(60);
          assert.equal(await hits(page), 1);
          await page.close();
        });

        test('a second tap a little away from Done leaves the caret too, and a later one moves it', async () => {
          const { page } = await tapped(
            { text: LINES, at: 0, completions: { display: 'popup' } },
            one,
          );
          await page.waitForTimeout(350);
          const [x, y] = middle((await barOf(page)).chip);
          await page.touchscreen.tap(x, y);
          await gone(page);
          const end = await caretOf(page);
          // Further than what stays covered.
          await page.touchscreen.tap(x + 60, y);
          await settled(page);
          assert.equal(await caretOf(page), end);
          await page.waitForTimeout(400);
          await page.touchscreen.tap(x + 60, y);
          await settled(page);
          assert.notEqual(await caretOf(page), end);
          await page.close();
        });

        test('the place of the tap that took an item stays covered in front of the bar', async () => {
          const { page } = await open('', {
            page: phone,
            layout: phoneLayout,
            items: [loop],
            completions: { display: 'auto' },
          });
          await setKeyboard(page, 400);
          await tapKeys(page, 'fo');
          const { rows } = await opened(page);
          const spot = middle(rows[0].box);
          await page.touchscreen.tap(...spot);
          const over = await page.evaluate(async ([x, y]) => {
            await window.codepad.until(() => document.querySelector('[data-codepad-snippet]'));
            await window.codepad.frames(1);
            const el = document.elementFromPoint(x, y);
            return el.closest('[data-codepad-suggestions]')?.dataset.codepadSuggestions ?? 'bar';
          }, spot);
          assert.equal(over, 'cover');
          await page.close();
        });

        test('a click on the bar while it slides out takes nothing', async () => {
          const { page } = await tapped({ motion: true });
          await page.waitForTimeout(400);
          const spot = middle((await barOf(page)).chip);
          await page.evaluate(([x, y]) => {
            const chip = document.elementFromPoint(x, y);
            window.view.apply(() => window.view.core.snippets.end());
            return window.codepad.frames(2).then(() => {
              const init = { bubbles: true, clientX: x, clientY: y, detail: 1 };
              chip.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerId: 3 }));
              chip.dispatchEvent(new PointerEvent('pointerup', { ...init, pointerId: 3 }));
              chip.dispatchEvent(new MouseEvent('click', init));
            });
          }, spot);
          // What a click on Done leaves for a moment.
          assert.equal(await page.locator('[data-codepad-suggestions="cover"]').count(), 0);
          await page.close();
        });

        test('no handles on what the editor selected, until a finger touches the text', async () => {
          const handles = (page) =>
            page.evaluate(
              () =>
                [...document.querySelectorAll('#a [data-handle]')].filter(
                  (el) => el.offsetParent && getComputedStyle(el).display !== 'none',
                ).length,
            );
          const item = { ...loop, insertText: loop.insertText.replace('$0', `\${0:body}`) };
          const { page } = await tapped({}, item);
          assert.ok(await page.evaluate(() => window.view.touchMode));
          assert.deepEqual([await selected(page), await handles(page)], ['i', 0]);
          await page.waitForTimeout(350);
          await tapChip(page);
          assert.deepEqual([await selected(page), await handles(page)], ['count', 0]);
          await page.evaluate(() => window.view.moveStop(false));
          await settled(page);
          assert.deepEqual([await selected(page), await handles(page)], ['i', 0]);
          await page.keyboard.press('Tab');
          await settled(page);
          assert.deepEqual([await selected(page), await handles(page)], ['count', 0]);
          // A tap on what is selected leaves it so.
          const { left, top } = await letterAt(page, 17);
          await page.touchscreen.tap(left + 3, top + 10);
          await settled(page);
          assert.deepEqual([await selected(page), await handles(page)], ['count', 2]);
          // The next one is the editor's again, the last one too.
          await page.evaluate(() => window.view.moveStop(true));
          await settled(page);
          assert.deepEqual([await selected(page), await handles(page)], ['body', 0]);
          // What the app selects after it has them as before.
          await page.evaluate(() => window.view.apply(() => window.view.core.selectAll()));
          await settled(page);
          assert.equal(await handles(page), 2);
          await page.close();
        });

        test('a finger on the bar scrolls no page, beside the chip too', async () => {
          const { page } = await tapped({
            layout: () => {
              Object.assign(document.getElementById('a').style, {
                width: '390px',
                height: '700px',
              });
              document.getElementById('b').remove();
              document.getElementById('c').style.height = '3000px';
            },
          });
          // Until nothing covers the place of the tap that took the item.
          await page.waitForTimeout(400);
          const { box, chip } = await barOf(page);
          for (const [x, y] of [middle(chip), middle(box), [380, box.top + 2]]) {
            // What the browser may do there is what the element and those around it allow.
            const held = await page.evaluate(
              ([x, y]) => {
                let el = document.elementFromPoint(x, y);
                while (el && getComputedStyle(el).touchAction !== 'none') el = el.parentElement;
                return !!el?.closest('[data-codepad-snippet]');
              },
              [x, y],
            );
            assert.ok(held, `${x} ${y}`);
            // Only Chromium's own protocol drags with a finger.
            if (engine !== chromium) continue;
            const cdp = await page.context().newCDPSession(page);
            const touch = (type, touchPoints) =>
              cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
            await touch('touchStart', [{ x, y }]);
            for (let i = 1; i <= 10; i++) await touch('touchMove', [{ x, y: y - i * 20 }]);
            await touch('touchEnd', []);
            await page.waitForTimeout(150);
            assert.equal(await page.evaluate(() => window.scrollY), 0, `${x} ${y}`);
          }
          await page.close();
        });

        if (engine === chromium)
          test('a finger that is down on the bar when it goes away presses nothing behind it, and a later tap does', async () => {
            const ends = {
              'the keyboard closes': (page) => setKeyboard(page, null),
              'the app ends it': (page) =>
                page.evaluate(() => window.view.apply(() => window.view.core.snippets.end())),
              'read only': (page) =>
                page.evaluate(() => window.view.setOptions({ readOnly: true })),
              'the editor goes away': (page) => page.evaluate(() => window.view.destroy()),
            };
            for (const [how, end] of Object.entries(ends))
              for (const motion of how === 'the app ends it' ? [false, true] : [false])
                for (const beside of [false, true]) {
                  const where = `${how}, ${beside ? 'beside the chip' : 'on it'}, motion ${motion}`;
                  const { page } = await tapped({ layout: overButton, motion });
                  await page.waitForTimeout(400);
                  const { box, chip } = await barOf(page);
                  const [x, y] = middle(beside ? box : chip);
                  const cdp = await page.context().newCDPSession(page);
                  const touch = (type, touchPoints) =>
                    cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
                  await touch('touchStart', [{ x, y }]);
                  await end(page);
                  await page.waitForTimeout(motion ? 300 : 50);
                  assert.equal(await barOf(page), null, where);
                  await touch('touchEnd', []);
                  await page.waitForTimeout(60);
                  assert.equal(await hits(page), 0, where);
                  // Longer than a click takes to come after its finger.
                  await page.waitForTimeout(500);
                  await page.touchscreen.tap(x, y);
                  await page.waitForTimeout(60);
                  assert.equal(await hits(page), 1, `later, ${where}`);
                  await page.close();
                }
          });

        test('a press on the bar whose end the page never hears of leaves nothing covered', async () => {
          for (const end of ['a move with no button', 'pointercancel', 'another finger']) {
            const { page } = await tapped({ layout: overButton });
            await page.waitForTimeout(400);
            const [x, y] = middle((await barOf(page)).chip);
            await page.evaluate(
              async ([end, x, y]) => {
                const mouse = end === 'a move with no button';
                const init = {
                  pointerId: 7,
                  pointerType: mouse ? 'mouse' : 'touch',
                  isPrimary: true,
                  bubbles: true,
                  clientX: x,
                  clientY: y,
                };
                const at = () => document.elementFromPoint(x, y);
                at().dispatchEvent(new PointerEvent('pointerdown', { ...init, buttons: 1 }));
                window.view.apply(() => window.view.core.snippets.end());
                await window.codepad.frames(2);
                window.held = !!at().closest('[data-codepad-snippet]');
                const type = mouse ? 'pointermove' : end === 'pointercancel' ? end : 'pointerdown';
                const pointerId = end === 'another finger' ? 8 : 7;
                document.body.dispatchEvent(new PointerEvent(type, { ...init, pointerId }));
              },
              [end, x, y],
            );
            assert.equal(await page.evaluate(() => window.held), true, end);
            await page.waitForTimeout(30);
            const left = await page.evaluate(
              ([x, y]) => !!document.elementFromPoint(x, y).closest('[data-codepad-snippet]'),
              [x, y],
            );
            assert.equal(left, false, end);
            await page.close();
          }
        });

        test('printing the page and the end of the editor take it away', async () => {
          const { page } = await tapped();
          const left = await page.evaluate(() => {
            window.dispatchEvent(new Event('beforeprint'));
            const host = document.querySelector('[data-codepad-snippet]');
            const printed = host.style.display;
            window.view.destroy();
            return [printed, document.querySelectorAll('[data-codepad-snippet]').length];
          });
          assert.deepEqual(left, ['none', 0]);
          await page.close();
        });
      });
    });

    test('a page that allows no styles but scripts, in a browser without popovers, draws the list as any other', async () => {
      const { page } = await open('', {
        items: [{ label: 'connect', kind: 'function', detail: 'net' }],
        csp: "style-src 'none'",
        layout: () => {
          delete HTMLElement.prototype.showPopover;
          delete HTMLElement.prototype.hidePopover;
        },
        motion: true,
      });
      await page.keyboard.type('co');
      await opened(page);
      await page.waitForFunction(
        () => document.querySelector('[data-codepad-suggestions] > *').getAnimations().length === 0,
      );
      const list = await listOf(page);
      assert.equal(list.rows[0].box.height, 28);
      const look = await page.evaluate(() => {
        const host = document.querySelector('[data-codepad-suggestions]');
        return [
          getComputedStyle(host.firstElementChild).backgroundColor,
          getComputedStyle(host.querySelector('[data-label] span')).fontWeight,
        ];
      });
      assert.notEqual(look[0], 'rgba(0, 0, 0, 0)');
      assert.equal(look[1], '700');
      await page.close();
    });

    // Only Chromium's own protocol has a finger that goes down and lifts later.
    if (engine === chromium)
      test('a finger that lifts after a letter closed the list under it does not move the caret', async () => {
        const text = `\n${Array.from({ length: 60 }, (_, i) => `line ${i} some text here`).join('\n')}`;
        for (const display of ['popup', 'strip'])
          for (const motion of [true, false]) {
            const { page } = await open(text, {
              at: 0,
              items: words(6),
              completions: { display },
              page: phone,
              layout: phoneLayout,
              motion,
            });
            await setKeyboard(page, 400);
            await tapKeys(page, 'co');
            const { rows } = await opened(page);
            const cdp = await page.context().newCDPSession(page);
            const touch = (type, touchPoints) =>
              cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
            const { left, top } = rows[2].box;
            await touch('touchStart', [{ x: left + 20, y: top + 12 }]);
            await tapKeys(page, ' ');
            // Until nothing of the list shows any more.
            await page.waitForFunction(() => {
              const list = document.querySelector('[data-codepad-suggestions] > :first-child');
              return list.offsetHeight === 0;
            });
            await touch('touchEnd', []);
            await closed(page);
            await settled(page);
            const { head } = await page.evaluate(() => window.view.core.selection);
            assert.equal(head, 3, `${display}, motion ${motion}`);
            await page.close();
          }
      });

    if (engine === chromium)
      test('a notch, a rounded corner and the bar at the bottom of a phone stay free', async () => {
        for (const [display, keyboard] of [
          ['strip', null],
          ['strip', 400],
          ['popup', null],
        ]) {
          const { page } = await open('co'.repeat(9), {
            items: words(9),
            completions: { display },
            page: phone,
            layout: phoneLayout,
            avoidKeyboard: true,
            lineNumbers: false,
            textPadding: 0,
            at: 0,
            safe: { left: 47, right: 47, bottom: 34 },
          });
          await setKeyboard(page, keyboard);
          await page.keyboard.type('co');
          const { box, rows } = await opened(page);
          const where = `${display}, keyboard ${keyboard}`;
          if (display === 'popup')
            assert.ok(box.left >= 54 && box.right <= 336, JSON.stringify(box));
          else {
            // The keyboard covers the bar at the bottom.
            assert.equal(box.bottom, keyboard ?? 666, where);
            assert.equal(rows[0].box.left, 57, where);
          }
          await page.close();
        }
      });

    if (engine === chromium)
      test('a phone turned around by 180 degrees moves the free side with it', async () => {
        const { page } = await open('', {
          items: words(9),
          completions: { display: 'strip' },
          page: { viewport: { width: 700, height: 390 } },
          safe: { left: 47, right: 0 },
        });
        await page.keyboard.type('co');
        const first = async () => (await listOf(page)).rows[0].box.left;
        await opened(page);
        assert.equal(await first(), 57);
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { left: 0, right: 47 } });
        await page.evaluate(() => {
          const angle = (window.screen.orientation.angle + 180) % 360;
          Object.defineProperty(window.screen.orientation, 'angle', { get: () => angle });
          window.dispatchEvent(new Event('orientationchange'));
        });
        await settled(page);
        assert.equal(await first(), 10);
        await page.close();
      });

    if (engine === chromium)
      test('in high contrast the highlighted row has the colors of the system, and the edge shows', async () => {
        const { page } = await open('', {
          items: [{ label: 'connect', kind: 'function', detail: 'net' }, { label: 'copy' }],
          forcedColors: 'active',
        });
        await page.keyboard.type('co');
        await opened(page);
        const [look, system] = await page.evaluate(() => {
          const host = document.querySelector('[data-codepad-suggestions]');
          const row = host.querySelector('[aria-selected="true"]');
          const probe = document.createElement('i');
          probe.style.cssText =
            'forced-color-adjust:none;color:HighlightText;background:Highlight;position:absolute;';
          document.body.append(probe);
          const { color, backgroundColor } = getComputedStyle(probe);
          return [
            [
              ...[...row.querySelectorAll('[data-label], [data-label] span, [data-detail]')].map(
                (el) => getComputedStyle(el).color,
              ),
              getComputedStyle(host.querySelector('[data-highlight]')).backgroundColor,
              getComputedStyle(host.firstElementChild).borderTopWidth,
            ],
            [color, color, color, backgroundColor, '1px'],
          ];
        });
        assert.deepEqual(look, system);
        await page.close();
      });
  });
}

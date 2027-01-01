import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { StyledCompletionOptions } from '../completionStyle';
import {
  CompletionRequests,
  completionOptions,
  completionsEvent,
  type PackedAnswer,
  packAnswer,
  snippetEvent,
} from '../completions';
import type { NativeCompletionRequest } from '../specs/CodeEditorView.nitro';
import type { Completion, CompletionAnswer, CompletionProvider, CompletionRequest } from '../types';

const ask = (id: number, word = 'co'): NativeCompletionRequest => ({
  id,
  word,
  start: 4,
  end: 4 + word.length,
  line: 1,
  column: 2,
  textBefore: word,
  language: 'javascript',
  inside: 'code',
  reason: 'typing',
  revision: 7,
});

// What an app can send despite the types.
const wrong = (value: unknown) => value as CompletionAnswer;

const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
beforeEach(() => {
  warn.mockClear();
});

// A module of its own that has warned about nothing yet, since a message shows once.
function fresh(): typeof CompletionRequests {
  let own = {} as typeof import('../completions');
  jest.isolateModules(() => {
    own = require('../completions');
  });
  return own.CompletionRequests;
}

const unreadable = (key: string) =>
  Object.defineProperty({}, key, {
    get() {
      throw Object.create(null);
    },
  });

// The requests of one editor, the answers it sent and the requests its provider saw.
function requestsOf(provider: CompletionProvider | undefined, Requests = CompletionRequests) {
  const answers: [number, PackedAnswer][] = [];
  const seen: CompletionRequest[] = [];
  const requests = new Requests(
    () =>
      provider &&
      ((request) => {
        seen.push(request);
        return provider(request);
      }),
    (id, packed) => answers.push([id, packed]),
  );
  return { requests, answers, seen };
}

const labels = (packed: PackedAnswer | undefined) => packed?.kept.map((item) => item.label);
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('CompletionRequests', () => {
  it('gives the provider the request and sends a sync answer in the same call', () => {
    const { requests, answers, seen } = requestsOf(() => [{ label: 'count' }]);
    requests.ask(ask(3));
    expect(seen[0]).toMatchObject({
      word: 'co',
      range: { start: 4, end: 6 },
      position: { line: 1, column: 2 },
      textBefore: 'co',
      language: 'javascript',
      inside: 'code',
      reason: 'typing',
      revision: 7,
    });
    expect(seen[0]?.signal.aborted).toBe(false);
    expect(answers.map(([id, packed]) => [id, labels(packed)])).toEqual([[3, ['count']]]);
  });

  it('sends an async answer once it is there, with its incomplete flag', async () => {
    const { requests, answers } = requestsOf(async () => ({
      items: [{ label: 'count' }],
      incomplete: true,
    }));
    requests.ask(ask(3));
    expect(answers).toEqual([]);
    await settled();
    expect(answers.map(([id, p]) => [id, labels(p), p.incomplete])).toEqual([[3, ['count'], true]]);
  });

  it('aborts the request before and drops its late answer', async () => {
    const finish: ((answer: CompletionAnswer) => void)[] = [];
    const { requests, answers, seen } = requestsOf(
      () => new Promise<CompletionAnswer>((resolve) => finish.push(resolve)),
    );
    requests.ask(ask(1));
    requests.ask(ask(2, 'cou'));
    expect(seen.map((r) => r.signal.aborted)).toEqual([true, false]);
    finish[1]?.([{ label: 'new' }]);
    finish[0]?.([{ label: 'old' }]);
    await settled();
    expect(answers.map(([id, p]) => [id, labels(p)])).toEqual([[2, ['new']]]);
    // An answered request has nothing left to abort.
    requests.ask(ask(0));
    expect(seen[1]?.signal.aborted).toBe(false);
  });

  it.each([
    ['id 0', (r: CompletionRequests) => r.ask(ask(0))],
    ['close', (r: CompletionRequests) => r.close()],
  ])('%s aborts without asking, and an answer after it goes nowhere', async (_name, stop) => {
    let finish: (answer: CompletionAnswer) => void = () => {};
    const { requests, answers, seen } = requestsOf(
      () =>
        new Promise<CompletionAnswer>((resolve) => {
          finish = resolve;
        }),
    );
    requests.ask(ask(1));
    stop(requests);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.signal.aborted).toBe(true);
    finish([{ label: 'late' }]);
    await settled();
    expect(answers).toEqual([]);
  });

  it('asks again after close, as an effect that runs twice does', () => {
    const { requests, answers } = requestsOf(() => [{ label: 'count' }]);
    requests.close();
    requests.ask(ask(1));
    expect(answers).toHaveLength(1);
  });

  it('answers with no items when the provider throws, and warns once', () => {
    const { requests, answers } = requestsOf(() => {
      throw new Error('no index yet');
    });
    requests.ask(ask(1));
    requests.ask(ask(2));
    expect(answers.map(([id, p]) => [id, labels(p)])).toEqual([
      [1, []],
      [2, []],
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatch(/no index yet/);
  });

  it('answers with no items when the provider rejects, and warns once', async () => {
    const { requests, answers } = requestsOf(() => Promise.reject(new Error('server is down')));
    requests.ask(ask(1));
    await settled();
    requests.ask(ask(2));
    await settled();
    expect(answers.map(([id, p]) => [id, labels(p)])).toEqual([
      [1, []],
      [2, []],
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'throws a symbol',
      () => {
        throw Symbol('no');
      },
    ],
    [
      'throws an object without a prototype',
      () => {
        throw Object.create(null);
      },
    ],
    ['rejects with an object without a prototype', () => Promise.reject(Object.create(null))],
    [
      'gives a then that throws',
      () =>
        Object.defineProperty({}, 'then', {
          value() {
            throw new Error('broken');
          },
        }),
    ],
    ['gives a then that cannot be read', () => unreadable('then')],
    ['gives items that cannot be read', () => unreadable('items')],
  ])('answers with no items when the provider %s', async (_name, provider) => {
    const { requests, answers } = requestsOf(provider as unknown as CompletionProvider, fresh());
    requests.ask(ask(1));
    await settled();
    expect(answers.map(([id, p]) => [id, labels(p)])).toEqual([[1, []]]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('warns once about ranges the core ignores: one without the caret, and extra edits on top of the word or of each other', () => {
    const at = (start: number, end: number) => ({ range: { start, end }, text: 'x' });
    const answersOf = (item: Completion) => {
      warn.mockClear();
      requestsOf(() => [item], fresh()).requests.ask({ ...ask(1), end: 10 });
      return warn.mock.calls.map(([message]) => String(message));
    };
    // The word is 4 to 10, the caret is at 6.
    expect(answersOf({ label: 'a', range: { start: 7, end: 9 } })).toEqual([
      expect.stringContaining('caret'),
    ]);
    expect(answersOf({ label: 'a', extraEdits: [at(9, 12)] })).toEqual([
      expect.stringContaining('overlaps'),
    ]);
    expect(answersOf({ label: 'a', extraEdits: [at(20, 24), at(22, 30)] })).toEqual([
      expect.stringContaining('overlaps'),
    ]);
    expect(
      answersOf({ label: 'a', range: { start: 0, end: 6 }, extraEdits: [at(0, 0), at(6, 9)] }),
    ).toEqual([]);
  });

  it('says nothing about a provider that rejects because it was aborted', async () => {
    const { requests, answers } = requestsOf(
      ({ signal }) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new Error('aborted'))),
        ),
    );
    requests.ask(ask(1));
    requests.ask(ask(0));
    await settled();
    expect(answers).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('takes the first answer of a provider that answers twice', () => {
    const twice = {
      // biome-ignore lint/suspicious/noThenProperty: a promise of another library can call back twice.
      then(done: (answer: CompletionAnswer) => void) {
        done([{ label: 'first' }]);
        done([{ label: 'second' }]);
      },
    };
    const { requests, answers } = requestsOf(() => twice as unknown as Promise<CompletionAnswer>);
    requests.ask(ask(1));
    expect(answers.map(([, p]) => labels(p))).toEqual([['first']]);
  });

  it('answers with no items when the prop lost its provider, so the list stops waiting', () => {
    const { requests, answers } = requestsOf(undefined);
    requests.ask(ask(1));
    expect(answers.map(([id, p]) => [id, labels(p)])).toEqual([[1, []]]);
  });

  it('gives a row back as the object of the provider, and a built-in word as label and kind', () => {
    const count: Completion = { label: 'count', kind: 'variable', detail: 'app' };
    const { requests } = requestsOf(() => [{ label: 'other' }, count]);
    requests.ask(ask(1));
    expect(requests.item({ index: 1, label: 'count', kind: 'variable' })).toBe(count);
    expect(requests.item({ index: -1, label: 'const', kind: 'keyword' })).toEqual({
      label: 'const',
      kind: 'keyword',
    });
  });

  it('finds the object of a row that a newer answer renumbered', () => {
    const count: Completion = { label: 'count' };
    const replies: Completion[][] = [[count], [{ label: 'other' }]];
    const { requests } = requestsOf(() => replies.shift());
    requests.ask(ask(1));
    requests.ask(ask(2));
    expect(requests.item({ index: 0, label: 'count', kind: 'text' })).toBe(count);
  });
});

describe('packAnswer', () => {
  it('packs ten ints per item, the ranges of its extra edits behind them, and the texts in order', () => {
    const { items, text, incomplete } = packAnswer([
      { label: 'a' },
      {
        label: 'map',
        insertText: 'map()',
        detail: 'Array',
        filterText: 'mp',
        sortText: '1',
        kind: 'method',
        range: { start: 2, end: 5 },
        extraEdits: [{ range: { start: 0, end: 0 }, text: 'use x\n' }],
      },
    ]);
    expect([...items]).toEqual([
      ...[1, -1, -1, -1, -1, 10, 0, -1, -1, 0],
      ...[3, 5, 5, 2, 1, 1, 0, 2, 5, 1],
      ...[0, 0, 6],
    ]);
    expect(text).toBe('amapmap()Arraymp1use x\n');
    expect(incomplete).toBe(false);
  });

  it('says which items hold placeholders, and takes any other value than true as none', () => {
    const given = [true, false, undefined, null, 'true', 1];
    const { items } = packAnswer(
      wrong(given.map((snippet, i) => ({ label: `f${i}`, insertText: 'f($1)', snippet }))),
    );
    expect(given.map((_, i) => items[i * 10 + 6])).toEqual([1, 0, 0, 0, 0, 0]);
    expect(warn.mock.calls).toEqual([[expect.stringContaining('snippet has to be true or false')]]);
  });

  it('takes null and undefined as no items, without a warning', () => {
    for (const answer of [null, undefined, [], { items: [] }]) {
      expect(packAnswer(answer).items).toHaveLength(0);
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it('takes anything that is no list as no items, and warns', () => {
    for (const answer of ['map', 12, { items: null }, { label: 'map' }]) {
      expect(packAnswer(wrong(answer)).items).toHaveLength(0);
    }
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('skips what has no label and warns once, so an index still finds its item', () => {
    const good = { label: 'good' };
    const packed = packAnswer(
      wrong([{ label: 4 }, null, 'text', {}, { label: '' }, good, { labels: 'x' }]),
    );
    expect(packed.kept).toEqual([good]);
    expect(packed.kept[0]).toBe(good);
    expect(packed.items).toHaveLength(10);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['NaN', { start: Number.NaN, end: 5 }, [-1, -1]],
    ['reversed', { start: 9, end: 5 }, [-1, -1]],
    ['negative', { start: -3, end: 5 }, [-1, -1]],
    ['a position of a language server', { start: { line: 1 }, end: { line: 1 } }, [-1, -1]],
    ['past the end', { start: 2, end: 1e12 }, [2, 2147483647]],
    ['open', { start: 2, end: Number.POSITIVE_INFINITY }, [2, 2147483647]],
    ['a fraction', { start: 2.5, end: 5.9 }, [2, 5]],
  ])('a range that is %s', (_name, range, expected) => {
    const { items } = packAnswer(wrong([{ label: 'a', range }]));
    expect([...items.subarray(7, 9)]).toEqual(expected);
  });

  it('drops a broken extra edit and keeps the item with the others', () => {
    const { items, text } = packAnswer(
      wrong([
        {
          label: 'a',
          extraEdits: [
            { range: { start: Number.NaN, end: 0 }, text: 'x' },
            { range: { start: 4, end: 1 }, text: 'x' },
            { range: { start: 0, end: 0 } },
            null,
            { range: { start: 1, end: 2 }, text: 'ok' },
          ],
        },
        { label: 'b', extraEdits: 'none' },
      ]),
    );
    expect([...items.subarray(9, 13)]).toEqual([1, 1, 2, 2]);
    expect(items).toHaveLength(23);
    expect(text).toBe('aokb');
  });

  it('takes a text that is no string as absent and an unknown kind as text', () => {
    const { items } = packAnswer(wrong([{ label: 'a', insertText: 5, detail: {}, kind: 'Fn' }]));
    expect([...items.subarray(0, 6)]).toEqual([1, -1, -1, -1, -1, 10]);
  });

  it('keeps the first 20,000 of a longer answer and warns once', () => {
    const packed = packAnswer(Array.from({ length: 50_000 }, (_, i) => ({ label: `name${i}` })));
    expect(packed.kept).toHaveLength(20_000);
    expect(packed.items).toHaveLength(200_000);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('completionOptions', () => {
  const off = {
    enabled: false,
    builtIn: true,
    provider: false,
    triggerCharacters: '',
    minLength: 2,
    display: 'none',
    labels: {
      loading: '',
      empty: '',
      counts: [] as string[],
      kinds: [] as string[],
      next: '',
      done: '',
    },
  };
  it.each([
    ['nothing', undefined, off],
    ['false', false, off],
    ['true', true, { ...off, enabled: true }],
    ['no options', {}, { ...off, enabled: true }],
    [
      'every option',
      { provider: () => null, builtIn: false, triggerCharacters: ['.', ':'], minLength: 3 },
      {
        ...off,
        enabled: true,
        builtIn: false,
        provider: true,
        triggerCharacters: '.:',
        minLength: 3,
      },
    ],
    // A longer one asks at its last character, where it is complete.
    [
      'a long trigger',
      { triggerCharacters: ['->', ''] },
      { ...off, enabled: true, triggerCharacters: '>' },
    ],
    // Not what the types allow, and a render must not fail on it.
    [
      'a string of triggers',
      { triggerCharacters: '.:' as unknown as string[] },
      { ...off, enabled: true, triggerCharacters: '.:' },
    ],
    [
      'null for the triggers',
      { triggerCharacters: null as unknown as string[] },
      { ...off, enabled: true },
    ],
    ['no length', { minLength: 0 }, { ...off, enabled: true, minLength: 1 }],
    ['NaN', { minLength: Number.NaN }, { ...off, enabled: true }],
    [
      'a length that is a text',
      { minLength: 'abc' as unknown as number },
      { ...off, enabled: true },
    ],
    ['null for a length', { minLength: null as unknown as number }, { ...off, enabled: true }],
    ['null for builtIn', { builtIn: null as unknown as boolean }, { ...off, enabled: true }],
    [
      'a length that never comes',
      { minLength: Number.POSITIVE_INFINITY },
      { ...off, enabled: true, minLength: 20 },
    ],
  ])('%s', (_name, prop, expected) => {
    expect(completionOptions(prop, true)).toEqual(expected);
  });

  it('is off without a listener and a display, since the keys of a list nobody sees would put in words', () => {
    expect(completionOptions(true, false)).toEqual(off);
    expect(completionOptions({ provider: () => null, display: 'none' }, false).enabled).toBe(false);
    expect(completionOptions({ display: 'none' }, true).enabled).toBe(true);
  });

  it.each(['web', 'android', 'ios'] as const)(
    'is on without a listener on %s once a display is asked for that the editor draws there',
    (platform) => {
      const enabled = (display?: string) =>
        completionOptions({ display } as StyledCompletionOptions, false, platform).enabled;
      expect(['auto', 'popup', 'strip'].map(enabled)).toEqual([true, true, true]);
      expect(['none', 'Popup', undefined].map(enabled)).toEqual([false, false, false]);
    },
  );

  it('passes a display it knows and takes anything else as none', () => {
    const display = (value: unknown) =>
      completionOptions({ display: value } as StyledCompletionOptions, true).display;
    expect(['auto', 'popup', 'strip', 'none'].map(display)).toEqual([
      'auto',
      'popup',
      'strip',
      'none',
    ]);
    expect(['Popup', '', null, undefined, 3].map(display)).toEqual(Array(5).fill('none'));
  });
});

describe('the texts of the list', () => {
  const texts = (labels?: unknown) =>
    completionOptions({ display: 'auto', labels } as StyledCompletionOptions, true).labels;

  it('are English without labels, with one suggestion in the singular', () => {
    const { loading, empty, next, done, counts } = texts();
    expect([loading, empty]).toEqual(['Loading suggestions', 'No suggestions']);
    expect([next, done]).toEqual(['Next', 'Done']);
    expect(counts).toHaveLength(100);
    expect([counts[0], counts[1], counts[99]]).toEqual([
      '1 suggestion',
      '2 suggestions',
      '100 suggestions',
    ]);
    expect(texts(null)).toEqual(texts());
  });

  it("take the app's words for the chip on the keyboard", () => {
    const { next, done } = texts({ next: 'Suivant', done: 4 });
    expect([next, done]).toEqual(['Suivant', 'Done']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('labels.done has to be a string'));
  });

  it('never leave that chip without a text, since it would be a button nobody can name', () => {
    const { next, done, empty } = texts({ next: '', done: '', empty: '' });
    expect([next, done]).toEqual(['Next', 'Done']);
    // The row of a list that found nothing can be left out.
    expect(empty).toBe('');
  });

  it('say each kind by its name in English, and nothing for a plain name', () => {
    expect(texts().kinds).toEqual([
      'function',
      'method',
      'variable',
      'constant',
      'property',
      'class',
      'type',
      'module',
      'keyword',
      'snippet',
      '',
    ]);
  });

  it("take the app's word for a kind, for a plain name too, and warn about what is none", () => {
    const own = texts({ kinds: { function: 'fonction', text: 'nom', class: 5, func: 'f' } }).kinds;
    expect(own).toEqual(['fonction', ...texts().kinds.slice(1, -1), 'nom']);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(texts({ kinds: { keyword: '' } }).kinds[8]).toBe('');
    for (const wrong of [null, undefined]) expect(texts({ kinds: wrong })).toEqual(texts());
    expect(warn).toHaveBeenCalledTimes(2);
    expect(texts({ kinds: 'nom' })).toEqual(texts());
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it('keep the default of each one that is missing', () => {
    expect(texts({ loading: 'Chargement' })).toEqual({ ...texts(), loading: 'Chargement' });
    expect(texts({ empty: 'Rien' })).toEqual({ ...texts(), empty: 'Rien' });
    const counts = Array.from({ length: 100 }, (_, i) => `${i + 1} mots`);
    expect(texts({ count: (n: number) => `${n} mots` })).toEqual({ ...texts(), counts });
  });

  it('take an empty text as it is, for a screen reader that says no count', () => {
    expect(texts({ count: () => '' }).counts).toEqual(Array(100).fill(''));
  });

  it('take the default for what is no text, and warn once about each cause', () => {
    const count = (n: number) => {
      if (n === 3) throw new Error('no plural for 3');
      return n === 2 ? undefined : `${n} mots`;
    };
    const { loading, counts } = texts({ loading: 5, count });
    expect(loading).toBe('Loading suggestions');
    expect(counts.slice(0, 4)).toEqual(['1 mots', '2 suggestions', '3 suggestions', '4 mots']);
    expect(texts({ count: 'mots' }).counts).toEqual(texts().counts);
    expect(warn).toHaveBeenCalledTimes(4);
    texts({ loading: 6, count: (n: number) => count(n) });
    expect(warn).toHaveBeenCalledTimes(4);
  });

  it('ask a function that stays the same for a few numbers only, until one says something else', () => {
    const count = jest.fn((n: number) => `${n} words`);
    const first = texts({ count });
    const asked = count.mock.calls.length;
    expect(texts({ count })).toEqual(first);
    expect(count.mock.calls.length - asked).toBeLessThan(10);
  });

  // One number of each plural form, so a switch between languages that share a form is seen.
  it.each([[1], [2], [3], [6], [7], [11], [100]])(
    'follow a language switch that shows at %p',
    (n) => {
      let word = 'item';
      const count = (of: number) => (of === n ? `${of} ${word}` : `${of} same`);
      expect(texts({ count }).counts[n - 1]).toBe(`${n} item`);
      word = 'itens';
      expect(texts({ count }).counts[n - 1]).toBe(`${n} itens`);
    },
  );

  it('are not worked out for an app that draws the list itself', () => {
    const count = jest.fn(() => 'some');
    const labels = { loading: 'x', empty: 'y', count };
    const none = { loading: '', empty: '', counts: [], kinds: [], next: '', done: '' };
    expect(completionOptions({ display: 'none', labels }, true).labels).toEqual(none);
    expect(count).not.toHaveBeenCalled();
  });
});

describe('completionsEvent', () => {
  it('is null for a closed list and holds the objects of the provider for an open one', () => {
    const count: Completion = { label: 'count' };
    const { requests } = requestsOf(() => [count]);
    requests.ask(ask(1));
    const list = {
      open: true,
      rows: [
        { index: 0, label: 'count', kind: 'text' as const },
        { index: -1, label: 'const', kind: 'keyword' as const },
      ],
      total: 340,
      selected: 1,
      start: 4,
      end: 6,
      loading: true,
      rect: { x: 50, y: 20, width: 1, height: 20 },
    };
    const event = completionsEvent(list, requests);
    expect(event).toEqual({
      items: [count, { label: 'const', kind: 'keyword' }],
      total: 340,
      selected: 1,
      range: { start: 4, end: 6 },
      rect: { x: 50, y: 20, width: 1, height: 20 },
      loading: true,
    });
    expect(event?.items[0]).toBe(count);
    expect(completionsEvent({ ...list, open: false }, requests)).toBeNull();
  });

  it("gives the app's own data back on the same item", () => {
    const data = { id: 7, docs: 'https://example.com' };
    const { requests, answers } = requestsOf(() => [{ label: 'count', data }]);
    requests.ask(ask(1));
    const event = completionsEvent(
      {
        open: true,
        rows: [{ index: 0, label: 'count', kind: 'text' }],
        total: 1,
        selected: 0,
        start: 4,
        end: 6,
        loading: false,
        rect: { x: 0, y: 0, width: 1, height: 20 },
      },
      requests,
    );
    expect(event?.items[0]?.data).toBe(data);
    expect(answers[0]?.[1].text).toBe('count');
  });

  it('keeps its items for rows that did not change, so a memoized list renders them once', () => {
    const replies: Completion[][] = [[{ label: 'count' }], [{ label: 'count' }]];
    const { requests } = requestsOf(() => replies.shift());
    requests.ask(ask(1));
    // Native sends new objects each time.
    const list = (selected: number, more: { label: string }[] = []) => ({
      open: true,
      rows: [
        { index: 0, label: 'count', kind: 'text' as const },
        { index: -1, label: 'const', kind: 'keyword' as const },
        ...more.map(({ label }) => ({ index: -1, label, kind: 'text' as const })),
      ],
      total: 2 + more.length,
      selected,
      start: 4,
      end: 6,
      loading: false,
      rect: { x: 50, y: selected, width: 1, height: 20 },
    });
    const items = (e: ReturnType<typeof list>) => completionsEvent(e, requests)?.items;
    const first = items(list(0));
    expect(items(list(1))).toBe(first);
    const longer = items(list(1, [{ label: 'console' }]));
    expect(longer).not.toBe(first);
    expect(longer?.[1]).toBe(first?.[1]);
    // A new answer has new objects, though they look the same.
    items(list(0));
    const old = items(list(0));
    requests.ask(ask(2));
    expect(items(list(0))).not.toBe(old);
  });
});

describe('snippetEvent', () => {
  it('gives the placeholder while there is one, and null after', () => {
    const native = { active: true, start: 4, end: 8, hasPrevious: true, last: false };
    expect(snippetEvent(native)).toEqual({
      range: { start: 4, end: 8 },
      hasPrevious: true,
      last: false,
    });
    expect(snippetEvent({ ...native, active: false })).toBeNull();
  });
});

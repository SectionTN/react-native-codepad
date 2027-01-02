import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { render } from '@testing-library/react-native';
import { Activity, createRef } from 'react';
import { Platform } from 'react-native';
import { CodeEditor } from '../CodeEditor';
import { popupColors, type StyledCompletionOptions } from '../completionStyle';
import type { CodeEditorViewProps } from '../specs/CodeEditorView.nitro';
import { textInputState } from '../textInputState';
import { githubLight } from '../themes/githubLight';
import type { CodeEditorProps, CodeEditorRef, Decoration } from '../types';

jest.mock('react-native-nitro-modules', () => ({
  getHostComponent: () => 'CodeEditorView',
  callback: (f: unknown) => ({ f }),
  NitroModules: { createHybridObject: () => ({ availableLanguages: () => [] }) },
}));

// Keeps one focused field, as React Native's registry does.
jest.mock('../textInputState', () => {
  let focused: unknown = null;
  const blur = (h: unknown) => {
    if (focused === h) focused = null;
  };
  return {
    textInputState: {
      registerInput: jest.fn(),
      unregisterInput: jest.fn(),
      focusInput: jest.fn((h: unknown) => {
        focused = h;
      }),
      blurInput: jest.fn(blur),
      currentlyFocusedInput: jest.fn(() => focused),
      blurTextInput: jest.fn(blur),
    },
  };
});
const state = jest.mocked(textInputState);

// The mocked callback() wraps every function prop as { f }, so the host props follow the Nitro spec in that shape.
type Wrapped<T> = T extends (...args: infer A) => infer R ? { f: (...args: A) => R } : T;
type HostProps = {
  [K in keyof CodeEditorViewProps]-?: Wrapped<NonNullable<CodeEditorViewProps[K]>>;
} & { hybridRef: { f: (ref: unknown) => void } };

type Rendered = Awaited<ReturnType<typeof render>>;

// The wrapper renders exactly one host element, so the root is the native view.
const host = (api: Rendered) => {
  if (!api.root) throw new Error('no host element rendered');
  return api.root.props as HostProps;
};

const listen = () => {};
const COMPLETION_REQUEST = {
  id: 9,
  word: 'co',
  start: 4,
  end: 6,
  line: 0,
  column: 6,
  textBefore: 'let co',
  language: 'javascript',
  inside: 'code',
  reason: 'typing',
  revision: 2,
} as const;

describe('CodeEditor', () => {
  it('wraps every callback once and reads the latest handler', async () => {
    const rows: [keyof HostProps, (h: jest.Mock) => CodeEditorProps, unknown][] = [
      ['onReady', (h) => ({ onReady: h }), undefined],
      [
        'onScroll',
        (h) => ({ onScroll: h }),
        { x: 0, y: 12, contentWidth: 100, contentHeight: 2000 },
      ],
      ['onSelectionChange', (h) => ({ onSelectionChange: h }), { anchor: 1, head: 4, revision: 2 }],
      [
        'onChange',
        (h) => ({ onChange: h }),
        { start: 0, end: 0, text: 'a', origin: 'input', revision: 1 },
      ],
      ['onChangeText', (h) => ({ onChangeText: h }), 'a'],
      ['onEditorFocus', (h) => ({ onFocus: h }), undefined],
      ['onEditorBlur', (h) => ({ onBlur: h }), undefined],
      ['onContentSizeChange', (h) => ({ onContentSizeChange: h }), { width: 360, height: 1200 }],
    ];
    for (const [hostProp, props, payload] of rows) {
      const first = jest.fn();
      const second = jest.fn();
      const api = await render(<CodeEditor {...props(first)} />);
      const before = host(api);
      await api.rerender(<CodeEditor {...props(second)} />);
      const after = host(api);
      expect(after[hostProp]).toBe(before[hostProp]);
      expect(after.hybridRef).toBe(before.hybridRef);
      (after[hostProp] as { f: (p?: unknown) => void }).f(payload);
      expect(first).not.toHaveBeenCalled();
      if (payload === undefined) expect(second).toHaveBeenCalledTimes(1);
      else expect(second).toHaveBeenCalledWith(payload);
    }
  });

  it('answers reads before the native object exists and forwards afterwards', async () => {
    const ref = createRef<CodeEditorRef>();
    const props = host(await render(<CodeEditor ref={ref} />));
    expect(ref.current?.getText()).toBe('');
    expect(ref.current?.getLineCount()).toBe(1);
    const setText = jest.fn(() => Promise.resolve());
    props.hybridRef.f({
      getText: () => 'abc',
      getLength: () => 3,
      getLineCount: () => 1,
      getLine: () => 'abc',
      getRevision: () => 0,
      setText,
    });
    expect(ref.current?.getText()).toBe('abc');
    await ref.current?.setText('x');
    expect(setText).toHaveBeenCalledWith('x', false);
    await ref.current?.setText('y', { keepHistory: true });
    expect(setText).toHaveBeenCalledWith('y', true);
  });

  it('normalizes theme tokens into structs', async () => {
    const theme = {
      ...githubLight,
      tokens: { keyword: '#f00', comment: { color: '#0f0', italic: true } },
    };
    const props = host(await render(<CodeEditor theme={theme} />));
    expect(props.theme.tokens).toEqual({
      keyword: { color: '#f00', bold: false, italic: false },
      comment: { color: '#0f0', bold: false, italic: true },
    });
  });

  it('fills the prop defaults and passes explicit values through', async () => {
    const api = await render(<CodeEditor />);
    const props = host(api);
    expect(props).toMatchObject({
      initialValue: '',
      language: '',
      fontFamily: '',
      fontSize: 14,
      lineHeight: 1.4,
      lineNumbers: true,
      softWrap: false,
      readOnly: false,
      highlightActiveLine: true,
      matchBrackets: true,
      placeholder: '',
      scrollEnabled: true,
      textPadding: 8,
      avoidKeyboard: false,
      tabSize: 4,
      insertSpaces: true,
      autoIndent: true,
      autoCloseBrackets: true,
      suggestions: 'off',
      autoFocus: false,
    });
    // A removed prop would reach Nitro as null, which it rejects; the insets keep one identity across renders.
    expect(props.contentInsets).toEqual({});
    await api.rerender(<CodeEditor />);
    expect(host(api).contentInsets).toBe(props.contentInsets);
    expect(props.onChangeText).toBeUndefined();
    const custom = host(
      await render(
        <CodeEditor
          softWrap
          matchBrackets={false}
          avoidKeyboard
          placeholder="Type here"
          contentInsets={{ bottom: 40 }}
          textPadding={0}
        />,
      ),
    );
    expect(custom).toMatchObject({
      softWrap: true,
      matchBrackets: false,
      avoidKeyboard: true,
      placeholder: 'Type here',
      contentInsets: { bottom: 40 },
      textPadding: 0,
    });
  });

  it('keyboardOffset reaches the native view and a removed one goes back to 0', async () => {
    const api = await render(<CodeEditor avoidKeyboard keyboardOffset={52} />);
    expect(host(api).keyboardOffset).toBe(52);
    await api.rerender(<CodeEditor avoidKeyboard />);
    expect(host(api).keyboardOffset).toBe(0);
  });

  it('keeps onChangeText on the native view after the handler goes away', async () => {
    const api = await render(<CodeEditor onChangeText={() => {}} />);
    const wired = host(api).onChangeText;
    expect(wired).toBeDefined();
    await api.rerender(<CodeEditor />);
    expect(host(api).onChangeText).toBe(wired);
  });

  it('maps the selection and scroll methods onto the native object', async () => {
    const ref = createRef<CodeEditorRef>();
    const props = host(await render(<CodeEditor ref={ref} />));
    expect(ref.current?.getSelection()).toEqual({ anchor: 0, head: 0 });
    expect(ref.current?.getCursorRect()).toBeNull();
    expect(ref.current?.getVisibleLines()).toEqual({ first: 0, last: 0 });
    const native = {
      getText: () => '',
      getLength: () => 0,
      getLineCount: () => 1,
      getLine: () => '',
      getRevision: () => 0,
      setText: jest.fn(() => Promise.resolve()),
      getSelection: () => ({ anchor: 2, head: 5, revision: 7 }),
      getTextInRange: jest.fn(() => 'bc'),
      offsetToPosition: () => ({ line: 1, column: 2 }),
      positionToOffset: jest.fn(() => 9),
      getCursorRect: () => undefined,
      getVisibleLines: () => ({ first: 3, last: 30 }),
      setSelection: jest.fn(() => Promise.resolve()),
      selectAll: jest.fn(() => Promise.resolve()),
      scrollToLine: jest.fn(() => Promise.resolve()),
      revealSelection: jest.fn(() => Promise.resolve()),
    };
    props.hybridRef.f(native);
    expect(ref.current?.getSelection()).toEqual({ anchor: 2, head: 5 });
    expect(ref.current?.getTextInRange({ start: 1, end: 3 })).toBe('bc');
    expect(native.getTextInRange).toHaveBeenCalledWith(1, 3);
    expect(ref.current?.offsetToPosition(5)).toEqual({ line: 1, column: 2 });
    expect(ref.current?.positionToOffset({ line: 1, column: 2 })).toBe(9);
    expect(native.positionToOffset).toHaveBeenCalledWith(1, 2);
    expect(ref.current?.getCursorRect()).toBeNull();
    expect(ref.current?.getVisibleLines()).toEqual({ first: 3, last: 30 });
    await ref.current?.setSelection({ anchor: 1, head: 3 });
    expect(native.setSelection).toHaveBeenCalledWith(1, 3);
    await ref.current?.scrollToLine(5);
    expect(native.scrollToLine).toHaveBeenCalledWith(5, false);
    await ref.current?.scrollToLine(6, { animated: true });
    expect(native.scrollToLine).toHaveBeenCalledWith(6, true);
    await ref.current?.selectAll();
    await ref.current?.revealSelection();
    expect(native.selectAll).toHaveBeenCalledTimes(1);
    expect(native.revealSelection).toHaveBeenCalledTimes(1);
  });

  it('maps the editing methods onto the native object', async () => {
    const ref = createRef<CodeEditorRef>();
    const props = host(await render(<CodeEditor ref={ref} />));
    expect(ref.current?.canUndo()).toBe(false);
    expect(ref.current?.isFocused()).toBe(false);
    await ref.current?.undo();
    const native = {
      canUndo: () => true,
      canRedo: () => false,
      isFocused: () => true,
      replaceRange: jest.fn(() => Promise.resolve()),
      insertText: jest.fn(() => Promise.resolve()),
      undo: jest.fn(() => Promise.resolve()),
      redo: jest.fn(() => Promise.resolve()),
      indent: jest.fn(() => Promise.resolve()),
      outdent: jest.fn(() => Promise.resolve()),
      cut: jest.fn(() => Promise.resolve()),
      copy: jest.fn(() => Promise.resolve()),
      paste: jest.fn(() => Promise.resolve()),
      focus: jest.fn(() => Promise.resolve()),
      blur: jest.fn(() => Promise.resolve()),
    };
    props.hybridRef.f(native);
    expect(ref.current?.canUndo()).toBe(true);
    expect(ref.current?.canRedo()).toBe(false);
    expect(ref.current?.isFocused()).toBe(true);
    await ref.current?.replaceRange({ start: 1, end: 3 }, 'xy');
    expect(native.replaceRange).toHaveBeenCalledWith(1, 3, 'xy');
    await ref.current?.insertText('q');
    expect(native.insertText).toHaveBeenCalledWith('q');
    await ref.current?.undo();
    await ref.current?.redo();
    await ref.current?.indent();
    await ref.current?.outdent();
    await ref.current?.cut();
    await ref.current?.copy();
    await ref.current?.paste();
    await ref.current?.focus();
    await ref.current?.blur();
    for (const fn of [
      native.undo,
      native.redo,
      native.indent,
      native.outdent,
      native.cut,
      native.copy,
      native.paste,
      native.focus,
      native.blur,
    ]) {
      expect(fn).toHaveBeenCalledTimes(1);
    }
  });

  it('maps the search methods onto the native object', async () => {
    const ref = createRef<CodeEditorRef>();
    const props = host(await render(<CodeEditor ref={ref} />));
    expect(await ref.current?.setSearch({ text: 'ab' })).toEqual({ count: 0, limited: false });
    expect(await ref.current?.findNext()).toBeNull();
    expect(await ref.current?.findPrevious()).toBeNull();
    expect(await ref.current?.replaceCurrent('x')).toBe(false);
    expect(await ref.current?.replaceAll('x')).toBe(0);
    await ref.current?.clearSearch();
    const native = {
      setSearch: jest.fn(() => Promise.resolve({ count: 3, limited: true })),
      findNext: jest.fn(() => Promise.resolve({ index: -1, total: 0 })),
      findPrevious: jest.fn(() => Promise.resolve({ index: 1, total: 3 })),
      replaceCurrent: jest.fn(() => Promise.resolve(true)),
      replaceAll: jest.fn(() => Promise.resolve(2)),
      clearSearch: jest.fn(() => Promise.resolve()),
    };
    props.hybridRef.f(native);
    expect(await ref.current?.setSearch({ text: 'ab' })).toEqual({ count: 3, limited: true });
    expect(native.setSearch).toHaveBeenCalledWith({
      text: 'ab',
      regex: false,
      caseSensitive: false,
      wholeWord: false,
    });
    await ref.current?.setSearch({ text: 'a.', regex: true, caseSensitive: true, wholeWord: true });
    expect(native.setSearch).toHaveBeenLastCalledWith({
      text: 'a.',
      regex: true,
      caseSensitive: true,
      wholeWord: true,
    });
    // Nitro cannot cross null inside a struct, so a total of 0 is the no-match sentinel.
    expect(await ref.current?.findNext()).toBeNull();
    expect(await ref.current?.findPrevious()).toEqual({ index: 1, total: 3 });
    expect(await ref.current?.replaceCurrent('x')).toBe(true);
    expect(native.replaceCurrent).toHaveBeenCalledWith('x');
    expect(await ref.current?.replaceAll('y')).toBe(2);
    expect(native.replaceAll).toHaveBeenCalledWith('y');
    await ref.current?.clearSearch();
    expect(native.clearSearch).toHaveBeenCalledTimes(1);
  });

  it('maps the caret and typing methods onto the native object', async () => {
    const ref = createRef<CodeEditorRef>();
    const props = host(await render(<CodeEditor ref={ref} />));
    await ref.current?.moveCaret('left');
    await ref.current?.typeText('a');
    await ref.current?.deleteBackward();
    await ref.current?.deleteForward();
    const native = {
      moveCaret: jest.fn(() => Promise.resolve()),
      typeText: jest.fn(() => Promise.resolve()),
      deleteBackward: jest.fn(() => Promise.resolve()),
      deleteForward: jest.fn(() => Promise.resolve()),
    };
    props.hybridRef.f(native);
    await ref.current?.moveCaret('up');
    expect(native.moveCaret).toHaveBeenCalledWith('up', false);
    await ref.current?.moveCaret('wordRight', { select: true });
    expect(native.moveCaret).toHaveBeenLastCalledWith('wordRight', true);
    await ref.current?.typeText('{');
    expect(native.typeText).toHaveBeenCalledWith('{');
    await ref.current?.deleteBackward();
    await ref.current?.deleteForward();
    expect(native.deleteBackward).toHaveBeenCalledTimes(1);
    expect(native.deleteForward).toHaveBeenCalledTimes(1);
  });

  it('passes decorations as flat structs with defaults', async () => {
    const decorations: Decoration[] = [
      { kind: 'underline', range: { start: 10, end: 14 }, color: '#C8322B' },
      {
        kind: 'underline',
        range: { start: 20, end: 24 },
        color: '#B8730E',
        style: 'wavy',
        thickness: 1.5,
        offset: 4,
      },
      { kind: 'gap', line: 6, rows: 2 },
      { kind: 'lineBackground', line: 6, color: '#FAE8E6' },
    ];
    const props = host(
      await render(<CodeEditor decorations={decorations} decorationsRevision={7} />),
    );
    const neutral = {
      start: -1,
      end: -1,
      line: -1,
      rows: 0,
      color: '',
      style: 'solid',
      thickness: 0,
      offset: 0,
    };
    expect(props.decorations).toEqual([
      {
        ...neutral,
        kind: 'underline',
        start: 10,
        end: 14,
        color: '#C8322B',
        thickness: 1,
        offset: 2,
      },
      {
        ...neutral,
        kind: 'underline',
        start: 20,
        end: 24,
        color: '#B8730E',
        style: 'wavy',
        thickness: 1.5,
        offset: 4,
      },
      { ...neutral, kind: 'gap', line: 6, rows: 2 },
      { ...neutral, kind: 'lineBackground', line: 6, color: '#FAE8E6' },
    ]);
    expect(props.decorationsRevision).toBe(7);
  });

  it('keeps one decorations array across renders', async () => {
    const decorations: Decoration[] = [{ kind: 'gap', line: 1, rows: 2 }];
    const api = await render(<CodeEditor decorations={decorations} />);
    const first = host(api).decorations;
    await api.rerender(<CodeEditor decorations={decorations} placeholder="x" />);
    expect(host(api).decorations).toBe(first);
    const empty = host(await render(<CodeEditor />));
    const other = host(await render(<CodeEditor />));
    expect(empty.decorations).toEqual([]);
    expect(empty.decorations).toBe(other.decorations);
    expect(empty.decorationsRevision).toBe(-1);
  });

  it('clears removed decorations for the current text, whatever decorationsRevision says', async () => {
    const decorations: Decoration[] = [{ kind: 'gap', line: 1, rows: 2 }];
    const api = await render(<CodeEditor decorations={decorations} decorationsRevision={3} />);
    await api.rerender(<CodeEditor decorationsRevision={3} />);
    expect(host(api).decorations).toEqual([]);
    expect(host(api).decorationsRevision).toBe(-1);
  });

  it('wires onGapLayout once a handler was set', async () => {
    const api = await render(<CodeEditor />);
    expect(host(api).onGapLayout).toBeUndefined();
    const handler = jest.fn();
    await api.rerender(<CodeEditor onGapLayout={handler} />);
    const wired = host(api).onGapLayout;
    expect(wired).toBeDefined();
    await api.rerender(<CodeEditor />);
    expect(host(api).onGapLayout).toBe(wired);
    const latest = jest.fn();
    await api.rerender(<CodeEditor onGapLayout={latest} />);
    const gaps = [{ line: 2, rect: { x: 0, y: 44, width: 300, height: 44 } }];
    host(api).onGapLayout.f(gaps);
    expect(latest).toHaveBeenCalledWith({ gaps });
    expect(handler).not.toHaveBeenCalled();
  });

  it('getGapRect returns null for no gap', async () => {
    const ref = createRef<CodeEditorRef>();
    const props = host(await render(<CodeEditor ref={ref} />));
    expect(ref.current?.getGapRect(2)).toBeNull();
    const rect = { x: 0, y: 44, width: 300, height: 44 };
    props.hybridRef.f({ getGapRect: (line: number) => (line === 2 ? rect : undefined) });
    expect(ref.current?.getGapRect(1)).toBeNull();
    expect(ref.current?.getGapRect(2)).toEqual(rect);
  });

  it('sends completions again only when an option changed, whatever the provider is', async () => {
    const api = await render(
      <CodeEditor completions={{ provider: () => [] }} onCompletionsChange={listen} />,
    );
    const sent = host(api).completions;
    expect(sent).toEqual({
      enabled: true,
      builtIn: true,
      provider: true,
      triggerCharacters: '',
      minLength: 2,
      display: 'none',
      labels: { loading: '', empty: '', counts: [], kinds: [], next: '', done: '' },
    });
    const latest = jest.fn(() => []);
    await api.rerender(
      <CodeEditor
        completions={{ provider: latest, triggerCharacters: [] }}
        onCompletionsChange={listen}
      />,
    );
    expect(host(api).completions).toBe(sent);
    host(api).onCompletionRequest.f(COMPLETION_REQUEST);
    expect(latest).toHaveBeenCalledTimes(1);
    await api.rerender(
      <CodeEditor completions={{ provider: latest, minLength: 1 }} onCompletionsChange={listen} />,
    );
    expect(host(api).completions).toMatchObject({ minLength: 1 });
  });

  it('sends the texts of the list again only when one says something else, whatever the function is', async () => {
    const editor = (labels: StyledCompletionOptions['labels']) => {
      const completions: StyledCompletionOptions = { display: 'popup', labels };
      return (
        <CodeEditor
          completions={completions as CodeEditorProps['completions']}
          onCompletionsChange={listen}
        />
      );
    };
    const api = await render(editor({ count: (n) => `${n} words` }));
    const sent = host(api).completions;
    expect(sent).toMatchObject({ display: 'popup' });
    expect(sent.labels.counts[4]).toBe('5 words');
    await api.rerender(editor({ count: (n) => `${n} words` }));
    expect(host(api).completions).toBe(sent);
    await api.rerender(editor({ count: (n) => (n === 77 ? 'many words' : `${n} words`) }));
    expect(host(api).completions.labels.counts[76]).toBe('many words');
  });

  it('sends the colors of the list with completions only, once per theme', async () => {
    const theme = { ...githubLight, popup: { match: '#0550ae' } };
    const editor = (props: CodeEditorProps) => <CodeEditor theme={theme} {...props} />;
    const api = await render(editor({}));
    // Native reads a whole popup or none, so what a theme gives in part has to stay here.
    expect(host(api).theme).not.toHaveProperty('popup');
    await api.rerender(editor({ completions: true, onCompletionsChange: listen }));
    const sent = host(api).theme;
    expect(sent.popup).toEqual(popupColors(theme));
    expect(sent.popup?.match).toBe('#0550ae');
    await api.rerender(editor({ completions: { minLength: 3 }, onCompletionsChange: listen }));
    expect(host(api).theme).toBe(sent);
    await api.rerender(editor({ completions: false, onCompletionsChange: listen }));
    expect(host(api).theme).not.toHaveProperty('popup');
  });

  it('turns completions off with an object, never with a null', async () => {
    const api = await render(<CodeEditor completions onCompletionsChange={listen} />);
    expect(host(api).completions).toMatchObject({ enabled: true });
    for (const completions of [false, undefined]) {
      await api.rerender(<CodeEditor completions={completions} onCompletionsChange={listen} />);
      expect(host(api).completions).toMatchObject({ enabled: false });
    }
  });

  it.each<'android' | 'ios'>(['android', 'ios'])(
    'has completions with a popup on without a listener on %s',
    async (os) => {
      const platform = jest.replaceProperty(Platform, 'OS', os);
      const completions: StyledCompletionOptions = { display: 'popup' };
      try {
        const api = await render(
          <CodeEditor completions={completions as CodeEditorProps['completions']} />,
        );
        expect(host(api).completions).toMatchObject({ enabled: true });
        expect(host(api).theme.popup).toBeDefined();
      } finally {
        platform.restore();
      }
    },
  );

  it('keeps completions without a display off while nobody listens, since nobody would see the list', async () => {
    const api = await render(<CodeEditor completions />);
    expect(host(api).completions).toMatchObject({ enabled: false });
    await api.rerender(<CodeEditor completions onCompletionsChange={listen} />);
    expect(host(api).completions).toMatchObject({ enabled: true });
    await api.rerender(<CodeEditor completions />);
    expect(host(api).completions).toMatchObject({ enabled: false });
  });

  it.each([[null], [false], ['log']])('counts %p for a listener as none', async (wrong) => {
    const listener = wrong as unknown as undefined;
    const api = await render(<CodeEditor completions onCompletionsChange={listener} />);
    expect(host(api).completions).toMatchObject({ enabled: false });
    expect(host(api).onCompletionsChange).toBeUndefined();
    // Native may still send the end of a list that was open for a listener before it.
    await api.rerender(<CodeEditor completions onCompletionsChange={listen} />);
    await api.rerender(<CodeEditor completions onCompletionsChange={listener} />);
    const closed = {
      open: false,
      rows: [],
      total: 0,
      selected: -1,
      start: 0,
      end: 0,
      loading: false,
    };
    const rect = { x: 0, y: 0, width: 0, height: 0 };
    expect(() => host(api).onCompletionsChange.f({ ...closed, rect })).not.toThrow();
  });

  it('takes the answer of the provider to native as 32-bit ints', async () => {
    const api = await render(<CodeEditor completions={{ provider: () => [{ label: 'count' }] }} />);
    const answerCompletions = jest.fn();
    host(api).hybridRef.f({ answerCompletions });
    host(api).onCompletionRequest.f(COMPLETION_REQUEST);
    const [id, items, text, incomplete] = answerCompletions.mock.calls[0] as [
      number,
      ArrayBuffer,
      string,
      boolean,
    ];
    expect([id, text, incomplete]).toEqual([9, 'count', false]);
    expect([...new Int32Array(items)]).toEqual([5, -1, -1, -1, -1, 10, 0, -1, -1, 0]);
  });

  it('aborts the provider when it unmounts and sends no answer after it', async () => {
    let finish = (_items: []) => {};
    const provider = jest.fn(
      (_request: { signal: AbortSignal }) =>
        new Promise<[]>((resolve) => {
          finish = resolve;
        }),
    );
    const api = await render(<CodeEditor completions={{ provider }} />);
    const answerCompletions = jest.fn();
    host(api).hybridRef.f({ answerCompletions });
    host(api).onCompletionRequest.f(COMPLETION_REQUEST);
    await api.unmount();
    expect(provider.mock.calls[0]?.[0].signal.aborted).toBe(true);
    finish([]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(answerCompletions).not.toHaveBeenCalled();
  });

  it('hands the list to onCompletionsChange with the objects of the provider, and null once closed', async () => {
    const count = { label: 'count', detail: 'app' };
    const api = await render(<CodeEditor completions={{ provider: () => [count] }} />);
    expect(host(api).onCompletionsChange).toBeUndefined();
    const handler = jest.fn();
    await api.rerender(
      <CodeEditor completions={{ provider: () => [count] }} onCompletionsChange={handler} />,
    );
    const wired = host(api).onCompletionsChange;
    host(api).onCompletionRequest.f(COMPLETION_REQUEST);
    const list = {
      open: true,
      rows: [{ index: 0, label: 'count', kind: 'text' as const }],
      total: 1,
      selected: 0,
      start: 4,
      end: 6,
      loading: false,
      rect: { x: 50, y: 20, width: 1, height: 20 },
    };
    wired.f(list);
    wired.f({ ...list, open: false, rows: [] });
    expect(handler.mock.calls).toEqual([
      [
        {
          items: [count],
          total: 1,
          selected: 0,
          range: { start: 4, end: 6 },
          rect: list.rect,
          loading: false,
        },
      ],
      [null],
    ]);
    await api.rerender(<CodeEditor />);
    expect(host(api).onCompletionsChange).toBe(wired);
  });

  it('tells the app that an open list is gone when it unmounts, and says nothing for a closed one', async () => {
    const handler = jest.fn();
    const rect = { x: 0, y: 0, width: 1, height: 20 };
    const list = {
      open: true,
      rows: [],
      total: 0,
      selected: -1,
      start: 0,
      end: 0,
      loading: true,
      rect,
    };
    for (const open of [true, false]) {
      const api = await render(<CodeEditor completions onCompletionsChange={handler} />);
      host(api).onCompletionsChange.f(list);
      if (!open) host(api).onCompletionsChange.f({ ...list, open });
      handler.mockClear();
      await api.unmount();
      expect(handler.mock.calls).toEqual(open ? [[null]] : []);
    }
  });

  it('hands the placeholder to onSnippetChange, and null at the end or when it unmounts', async () => {
    const api = await render(<CodeEditor completions onCompletionsChange={listen} />);
    expect(host(api).onSnippetChange).toBeUndefined();
    const handler = jest.fn();
    const editor = (props: CodeEditorProps) => (
      <CodeEditor completions onCompletionsChange={listen} {...props} />
    );
    await api.rerender(editor({ onSnippetChange: handler }));
    const wired = host(api).onSnippetChange;
    const snippet = { active: true, start: 4, end: 8, hasPrevious: false, last: true };
    const event = { range: { start: 4, end: 8 }, hasPrevious: false, last: true };
    wired.f(snippet);
    wired.f({ ...snippet, active: false });
    expect(handler.mock.calls).toEqual([[event], [null]]);
    // A prop that goes away would reach native as null.
    await api.rerender(editor({}));
    expect(host(api).onSnippetChange).toBe(wired);
    await api.rerender(editor({ onSnippetChange: handler }));
    wired.f(snippet);
    handler.mockClear();
    await api.unmount();
    expect(handler.mock.calls).toEqual([[null]]);
  });

  it('says nothing about a snippet that ended before it unmounts', async () => {
    const handler = jest.fn();
    const api = await render(<CodeEditor onSnippetChange={handler} />);
    const ended = { active: false, start: 0, end: 0, hasPrevious: false, last: false };
    host(api).onSnippetChange.f({ ...ended, active: true });
    host(api).onSnippetChange.f(ended);
    handler.mockClear();
    await api.unmount();
    expect(handler).not.toHaveBeenCalled();
  });

  it('maps the snippet methods onto the native object, false before there is one', async () => {
    const ref = createRef<CodeEditorRef>();
    const props = host(await render(<CodeEditor ref={ref} />));
    expect(await ref.current?.nextSnippetStop()).toBe(false);
    expect(await ref.current?.previousSnippetStop()).toBe(false);
    const native = {
      nextSnippetStop: jest.fn(() => Promise.resolve(true)),
      previousSnippetStop: jest.fn(() => Promise.resolve(true)),
    };
    props.hybridRef.f(native);
    expect(await ref.current?.nextSnippetStop()).toBe(true);
    expect(native.previousSnippetStop).not.toHaveBeenCalled();
    expect(await ref.current?.previousSnippetStop()).toBe(true);
    expect(native.nextSnippetStop).toHaveBeenCalledTimes(1);
  });

  it('maps the completion methods onto the native object', async () => {
    const ref = createRef<CodeEditorRef>();
    const props = host(await render(<CodeEditor ref={ref} />));
    await ref.current?.showCompletions();
    expect(await ref.current?.acceptCompletion()).toBe(false);
    const native = {
      showCompletions: jest.fn(() => Promise.resolve()),
      hideCompletions: jest.fn(() => Promise.resolve()),
      selectCompletion: jest.fn(() => Promise.resolve()),
      acceptCompletion: jest.fn(() => Promise.resolve(true)),
    };
    props.hybridRef.f(native);
    await ref.current?.showCompletions();
    await ref.current?.hideCompletions();
    await ref.current?.selectCompletion(3);
    expect(native.showCompletions).toHaveBeenCalledTimes(1);
    expect(native.hideCompletions).toHaveBeenCalledTimes(1);
    expect(native.selectCompletion).toHaveBeenCalledWith(3);
    expect(await ref.current?.acceptCompletion(2)).toBe(true);
    expect(native.acceptCompletion).toHaveBeenLastCalledWith(2);
    await ref.current?.acceptCompletion();
    expect(native.acceptCompletion).toHaveBeenLastCalledWith(-1);
    await ref.current?.selectCompletion(-1);
    const accepts = native.acceptCompletion.mock.calls.length;
    const selects = native.selectCompletion.mock.calls.length;
    // indexOf gives -1 for an item that is gone, and onPress={accept} gives an event.
    for (const index of [Number.NaN, 1.5, -1, 1e300, 100, null, {}] as number[])
      expect(await ref.current?.acceptCompletion(index)).toBe(false);
    for (const index of [Number.NaN, 1.5, -2, 1e300, 100, {}] as number[])
      await ref.current?.selectCompletion(index);
    expect(native.acceptCompletion).toHaveBeenCalledTimes(accepts);
    expect(native.selectCompletion).toHaveBeenCalledTimes(selects);
  });
});

describe('CodeEditor in TextInputState', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  // Unregistered, Keyboard.dismiss and keyboardShouldPersistTaps leave the editor focused with the keyboard up.
  it('registers while mounted and records its focus, and unmounting clears both', async () => {
    const api = await render(<CodeEditor />);
    const instance = state.registerInput.mock.calls[0]?.[0];
    expect(instance).toBeTruthy();
    host(api).onEditorFocus.f();
    expect(state.focusInput).toHaveBeenLastCalledWith(instance);
    host(api).onEditorBlur.f();
    expect(state.blurInput).toHaveBeenLastCalledWith(instance);
    await api.unmount();
    expect(state.unregisterInput).toHaveBeenCalledWith(instance);
    expect(state.blurTextInput).not.toHaveBeenCalled();
  });

  // Unmounted while focused, the editor left Android to give the focus and the open keyboard to the editor behind it.
  it('blurs a focused editor before it unmounts, as a TextInput does', async () => {
    const api = await render(<CodeEditor />);
    const instance = state.registerInput.mock.calls[0]?.[0];
    host(api).onEditorFocus.f();
    await api.unmount();
    expect(state.blurTextInput).toHaveBeenCalledWith(instance);
    expect(state.currentlyFocusedInput()).toBeNull();
  });

  // An Activity hides by running effect cleanups, which clear the record while the native editor keeps its focus.
  it('records a focused editor again when a hidden Activity shows it', async () => {
    const tree = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <CodeEditor />
      </Activity>
    );
    const api = await render(tree('visible'));
    host(api).hybridRef.f({ isFocused: () => true });
    await api.rerender(tree('hidden'));
    await api.rerender(tree('visible'));
    const instance = state.registerInput.mock.calls[0]?.[0];
    expect(state.registerInput).toHaveBeenCalledTimes(2);
    expect(state.focusInput).toHaveBeenLastCalledWith(instance);
  });
});

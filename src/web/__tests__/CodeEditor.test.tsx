import { beforeEach, expect, jest, test } from '@jest/globals';
import { act, render } from '@testing-library/react-native';
import { createRef, Suspense, startTransition, use, useLayoutEffect, useState } from 'react';
import { TextInput } from 'react-native';
import { popupColors } from '../../completionStyle';
import { githubDark } from '../../themes/githubDark';
import type { CodeEditorRef } from '../../types';
import type { ViewOptions } from '../EditorView';

// A view that draws in the microtask after its construction, as the page pump draws before React commits.
const mockViews: MockView[] = [];
class MockView {
  options: Partial<ViewOptions> = {};
  language = '';
  written: string[] = [];
  core = {
    text: jest.fn(() => this.written.join('')),
    setText: jest.fn((text: string, _keepHistory?: boolean) => this.written.push(text)),
  };
  constructor(_host: unknown, _m: unknown, text = '') {
    this.written.push(text);
    mockViews.push(this);
    queueMicrotask(() => this.options.onFirstDraw?.());
  }
  setOptions(next: Partial<ViewOptions>) {
    this.options = { ...this.options, ...next };
  }
  setLanguage(id: string) {
    this.language = id;
  }
  apply(edit: () => void) {
    edit();
  }
  focused = false;
  // Stands in for the textarea that holds the keyboard focus.
  input = {} as HTMLElement;
  focus = jest.fn(() => {
    this.focused = true;
    this.options.onFocus?.(this.input);
  });
  blur = jest.fn(() => {
    this.focused = false;
    this.options.onBlur?.();
  });
  typeText = jest.fn();
  deleteBackward = jest.fn();
  deleteForward = jest.fn();
  moveCaret = jest.fn();
  setDecorations = jest.fn();
  scrollToLine = jest.fn();
  setText(text: string, keepHistory: boolean) {
    this.core.setText(text, keepHistory);
  }
  gapRect = jest.fn(() => null);
  selectCompletion = jest.fn();
  acceptCompletion = jest.fn(() => true);
  moveStop = jest.fn((_forward: boolean) => true);
  destroy() {}
}

// The core load, resolved by the test.
const mockCore: {
  resolve: (m: object) => void;
  reject: (e: Error) => void;
  promise: Promise<object>;
} = {
  resolve: () => {},
  reject: () => {},
  promise: Promise.resolve({}),
};

jest.mock('../EditorView', () => ({ EditorView: MockView }));
jest.mock('../loader', () => ({ loadCore: () => mockCore.promise }));

const { CodeEditor } = require('../CodeEditor') as typeof import('../CodeEditor');

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function settled<T>(promise: Promise<T>): Promise<T | 'hung'> {
  return Promise.race([promise, new Promise<'hung'>((r) => setTimeout(() => r('hung'), 100))]);
}

beforeEach(() => {
  mockViews.length = 0;
  mockCore.promise = new Promise((resolve, reject) => {
    mockCore.resolve = resolve;
    mockCore.reject = reject;
  });
});

test('fires onReady when the first draw comes before React commits the view', async () => {
  const onReady = jest.fn();
  await render(<CodeEditor language="python" onReady={onReady} />);
  await act(async () => {
    mockCore.resolve({});
    await tick();
  });
  expect(mockViews).toHaveLength(1);
  expect(mockViews[0]?.language).toBe('python');
  expect(onReady).toHaveBeenCalledTimes(1);
});

test('applies a write made before the core loads once it does', async () => {
  const ref = createRef<CodeEditorRef>();
  await render(<CodeEditor ref={ref} />);
  const write = ref.current?.setText('saved');
  await act(async () => {
    mockCore.resolve({});
    await tick();
  });
  await expect(settled(write as Promise<void>)).resolves.toBeUndefined();
  expect(mockViews[0]?.core.setText).toHaveBeenCalledWith('saved', false);
});

test('settles a write left waiting when the editor unmounts before the core loads', async () => {
  const ref = createRef<CodeEditorRef>();
  const api = await render(<CodeEditor ref={ref} />);
  const write = ref.current?.setText('lost');
  await api.unmount();
  await expect(settled(write as Promise<void>)).resolves.toBeUndefined();
  mockCore.resolve({});
  await tick();
  expect(mockViews).toHaveLength(0);
});

test('a handle kept after unmount neither reads nor writes the closed editor', async () => {
  const ref = createRef<CodeEditorRef>();
  const api = await render(<CodeEditor ref={ref} initialValue="first" />);
  await act(async () => {
    mockCore.resolve({});
    await tick();
  });
  const handle = ref.current as CodeEditorRef;
  const view = mockViews[0] as MockView;
  expect(handle.getText()).toBe('first');
  view.core.text.mockClear();
  await api.unmount();
  await handle.setText('late');
  expect(handle.getText()).toBe('');
  expect(view.core.setText).not.toHaveBeenCalled();
  expect(view.core.text).not.toHaveBeenCalled();
});

// The copies of a placeholder that wait for the end of a composed word go in as the editor closes.
test('sends onChangeText what the editor writes while it unmounts', async () => {
  const texts: string[] = [];
  const api = await render(
    <CodeEditor initialValue="f(aa, count)" onChangeText={(text) => texts.push(text)} />,
  );
  await act(async () => {
    mockCore.resolve({});
    await tick();
  });
  const view = mockViews[0] as MockView;
  view.destroy = () => {
    view.core.text.mockReturnValue('f(count, count)');
    view.options.onText?.();
  };
  await api.unmount();
  expect(texts).toEqual(['f(count, count)']);
});

test('settles a write made after the core failed to load', async () => {
  const ref = createRef<CodeEditorRef>();
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  await render(<CodeEditor ref={ref} />);
  await act(async () => {
    mockCore.reject(new Error('[codepad] could not load /codepad/codepad.js'));
    await tick();
  });
  const write = ref.current?.setText('late');
  await expect(settled(write as Promise<void>)).resolves.toBeUndefined();
  warn.mockRestore();
});

test('focus and blur reach the view, isFocused reads it, and onFocus and onBlur fire', async () => {
  const ref = createRef<CodeEditorRef>();
  const onFocus = jest.fn();
  const onBlur = jest.fn();
  await render(<CodeEditor ref={ref} onFocus={onFocus} onBlur={onBlur} />);
  await act(async () => {
    mockCore.resolve({});
    await tick();
  });
  await ref.current?.focus();
  expect(mockViews[0]?.focus).toHaveBeenCalledTimes(1);
  expect(ref.current?.isFocused()).toBe(true);
  await ref.current?.blur();
  expect(ref.current?.isFocused()).toBe(false);
  expect([onFocus.mock.calls.length, onBlur.mock.calls.length]).toEqual([1, 1]);
});

// Unrecorded, Keyboard.dismiss on react-native-web leaves the textarea focused and the keyboard up.
test('focus records the textarea in TextInput.State, which Keyboard.dismiss blurs', async () => {
  const focusTextInput = jest.spyOn(TextInput.State, 'focusTextInput').mockImplementation(() => {});
  const ref = createRef<CodeEditorRef>();
  await render(<CodeEditor ref={ref} />);
  await act(async () => {
    mockCore.resolve({});
    await tick();
  });
  await ref.current?.focus();
  expect(focusTextInput).toHaveBeenCalledWith(mockViews[0]?.input);
  focusTextInput.mockRestore();
});

test('typeText, deleteBackward, deleteForward and moveCaret made before the core loads reach the view', async () => {
  const ref = createRef<CodeEditorRef>();
  await render(<CodeEditor ref={ref} />);
  const calls = [
    ref.current?.typeText('x'),
    ref.current?.deleteBackward(),
    ref.current?.deleteForward(),
    ref.current?.moveCaret('pageDown', { select: true }),
  ];
  await act(async () => {
    mockCore.resolve({});
    await tick();
  });
  await expect(settled(Promise.all(calls))).resolves.not.toBe('hung');
  const view = mockViews[0] as MockView;
  expect(view.typeText).toHaveBeenCalledWith('x');
  expect(view.deleteBackward).toHaveBeenCalledTimes(1);
  expect(view.deleteForward).toHaveBeenCalledTimes(1);
  expect(view.moveCaret).toHaveBeenCalledWith('pageDown', true);
});

test('focus called before the core loads focuses the editor once it does', async () => {
  const ref = createRef<CodeEditorRef>();
  await render(<CodeEditor ref={ref} />);
  const focused = ref.current?.focus();
  await act(async () => {
    mockCore.resolve({});
    await tick();
  });
  await expect(settled(focused as Promise<void>)).resolves.toBeUndefined();
  expect(mockViews[0]?.focus).toHaveBeenCalledTimes(1);
});

test('decorations passed before the core loads apply once it does', async () => {
  const items = [{ kind: 'gap' as const, line: 0, rows: 2 }];
  await render(<CodeEditor decorations={items} decorationsRevision={3} />);
  await act(async () => {
    mockCore.resolve({});
    await tick();
  });
  expect(mockViews[0]?.setDecorations).toHaveBeenCalledWith(items, 3);
});

test('decorations passed at mount are on the view when it first draws, and sent once', async () => {
  const items = [{ kind: 'gap' as const, line: 0, rows: 2 }];
  let atReady: unknown[][] = [];
  const onReady = () => {
    atReady = [...(mockViews[0]?.setDecorations.mock.calls ?? [])];
  };
  await render(<CodeEditor decorations={items} decorationsRevision={3} onReady={onReady} />);
  await act(async () => {
    mockCore.resolve({});
    await tick();
  });
  expect(atReady).toEqual([[items, 3]]);
  expect(mockViews[0]?.setDecorations).toHaveBeenCalledTimes(1);
});

test('a render that never commits keeps its decorations, options and handlers off the first draw', async () => {
  const shown = [{ kind: 'gap' as const, line: 0, rows: 1 }];
  const pending = [{ kind: 'gap' as const, line: 1, rows: 2 }];
  const never = new Promise<never>(() => {});
  function Hold({ wait }: { wait: boolean }) {
    if (wait) use(never);
    return null;
  }
  // Which render's onReady ran, with the font size the view had at its first draw.
  const ready: [string, number | undefined][] = [];
  const readyFrom = (name: string) => () => ready.push([name, mockViews[0]?.options.fontSize]);
  const committedReady = readyFrom('committed');
  const droppedReady = readyFrom('dropped');
  let update: (items: typeof shown) => void = () => {};
  function App() {
    const [items, setItems] = useState(shown);
    update = setItems;
    return (
      <Suspense fallback={null}>
        <CodeEditor
          decorations={items}
          decorationsRevision={0}
          fontSize={items === shown ? 14 : 20}
          onReady={items === shown ? committedReady : droppedReady}
        />
        <Hold wait={items !== shown} />
      </Suspense>
    );
  }
  await render(<App />);
  // The transition renders the editor with the pending props, then suspends on Hold and never commits.
  await act(async () => {
    startTransition(() => update(pending));
    await tick();
  });
  await act(async () => {
    mockCore.resolve({});
    await tick();
  });
  expect(mockViews[0]?.setDecorations.mock.calls[0]).toEqual([shown, 0]);
  expect(mockViews[0]?.setDecorations).toHaveBeenCalledTimes(1);
  expect(ready).toEqual([['committed', 14]]);
});

test("a layout effect earlier in the tree that focuses the editor reaches the same commit's onFocus", async () => {
  const ref = createRef<CodeEditorRef>();
  const calls: string[] = [];
  function Focuser({ n }: { n: number }) {
    useLayoutEffect(() => {
      if (n > 0) void ref.current?.focus();
    }, [n]);
    return null;
  }
  function App({ n }: { n: number }) {
    return (
      <>
        <Focuser n={n} />
        <CodeEditor ref={ref} onFocus={() => calls.push(`focus ${n}`)} />
      </>
    );
  }
  const { rerender } = await render(<App n={0} />);
  await act(async () => {
    mockCore.resolve({});
    await tick();
  });
  await rerender(<App n={1} />);
  expect(calls).toEqual(['focus 1']);
});

test('decorations without a revision are for the current text', async () => {
  const items = [{ kind: 'lineBackground' as const, line: 1, color: 'red' }];
  await render(<CodeEditor decorations={items} />);
  await act(async () => {
    mockCore.resolve({});
    await tick();
  });
  expect(mockViews[0]?.setDecorations).toHaveBeenCalledWith(items, -1);
});

test('removing decorations clears them for the current text, whatever decorationsRevision says', async () => {
  const items = [{ kind: 'gap' as const, line: 0, rows: 2 }];
  const { rerender } = await render(<CodeEditor decorations={items} decorationsRevision={3} />);
  await act(async () => {
    mockCore.resolve({});
    await tick();
  });
  await rerender(<CodeEditor decorationsRevision={3} />);
  expect(mockViews[0]?.setDecorations).toHaveBeenLastCalledWith([], -1);
});

test('scrollToLine passes animated to the view', async () => {
  const ref = createRef<CodeEditorRef>();
  await render(<CodeEditor ref={ref} />);
  await act(async () => {
    mockCore.resolve({});
    await tick();
  });
  await ref.current?.scrollToLine(5, { animated: true });
  await ref.current?.scrollToLine(6);
  expect(mockViews[0]?.scrollToLine).toHaveBeenNthCalledWith(1, 5, true);
  expect(mockViews[0]?.scrollToLine).toHaveBeenNthCalledWith(2, 6, false);
});

test('a list the app draws stays off while nobody listens, since nobody would see it', async () => {
  const own = { display: 'none' } as const;
  const api = await render(<CodeEditor completions={own} />);
  await act(async () => mockCore.resolve({}));
  const options = () => mockViews.at(-1)?.options;
  expect(options()?.completions?.enabled).toBe(false);
  await api.rerender(<CodeEditor completions={own} onCompletionsChange={() => {}} />);
  expect(options()?.completions?.enabled).toBe(true);
  expect(options()?.onCompletions).toBeDefined();
  await api.rerender(<CodeEditor completions={own} />);
  expect(options()?.completions?.enabled).toBe(false);
});

test('the editor draws the list for completions alone, with its colors', async () => {
  await render(<CodeEditor theme={githubDark} completions />);
  await act(async () => mockCore.resolve({}));
  const options = mockViews.at(-1)?.options;
  expect(options?.completions).toMatchObject({ enabled: true, display: 'auto' });
  expect(options?.popup).toEqual(popupColors(githubDark));
  expect(options?.onCompletions).toBeUndefined();
});

test.each([[null], [false], ['log']])('%p for a listener counts as none', async (wrong) => {
  const listener = wrong as unknown as undefined;
  await render(<CodeEditor completions={{ display: 'none' }} onCompletionsChange={listener} />);
  await act(async () => mockCore.resolve({}));
  expect(mockViews.at(-1)?.options.completions?.enabled).toBe(false);
  expect(mockViews.at(-1)?.options.onCompletions).toBeUndefined();
});

test('the view gets the colors of the list with completions only', async () => {
  const api = await render(<CodeEditor theme={githubDark} />);
  await act(async () => mockCore.resolve({}));
  const options = () => mockViews.at(-1)?.options;
  expect(options()?.popup).toBeUndefined();
  await api.rerender(<CodeEditor theme={githubDark} completions onCompletionsChange={() => {}} />);
  expect(options()?.popup).toEqual(popupColors(githubDark));
  await api.rerender(<CodeEditor theme={githubDark} />);
  expect(options()?.popup).toBeUndefined();
});

test('an inline provider and listener send no option again', async () => {
  const props = () => ({ completions: { provider: () => [] }, onCompletionsChange: () => {} });
  const api = await render(<CodeEditor {...props()} />);
  await act(async () => mockCore.resolve({}));
  const view = mockViews.at(-1) as MockView;
  const setOptions = jest.spyOn(view, 'setOptions');
  await api.rerender(<CodeEditor {...props()} />);
  expect(setOptions).not.toHaveBeenCalled();
});

test('acceptCompletion and selectCompletion take rows only', async () => {
  const ref = createRef<CodeEditorRef>();
  await render(<CodeEditor ref={ref} completions onCompletionsChange={() => {}} />);
  await act(async () => mockCore.resolve({}));
  const view = mockViews.at(-1) as MockView;
  // indexOf gives -1 for an item that is gone, and onPress={accept} gives an event.
  for (const index of [Number.NaN, 1.5, -1, 1e300, 100, {}] as number[])
    expect(await ref.current?.acceptCompletion(index)).toBe(false);
  for (const index of [Number.NaN, -2, {}] as number[]) await ref.current?.selectCompletion(index);
  expect(view.acceptCompletion).not.toHaveBeenCalled();
  expect(view.selectCompletion).not.toHaveBeenCalled();
  expect(await ref.current?.acceptCompletion()).toBe(true);
  expect(view.acceptCompletion).toHaveBeenLastCalledWith(-1);
  await ref.current?.acceptCompletion(99);
  expect(view.acceptCompletion).toHaveBeenLastCalledWith(99);
  await ref.current?.selectCompletion(-1);
  expect(view.selectCompletion).toHaveBeenLastCalledWith(-1);
});

test('the snippet methods reach the view, also when called before the core loads, and its event the app', async () => {
  const ref = createRef<CodeEditorRef>();
  const first = jest.fn();
  const api = await render(
    <CodeEditor ref={ref} completions onCompletionsChange={() => {}} onSnippetChange={first} />,
  );
  const early = ref.current?.nextSnippetStop();
  await act(async () => mockCore.resolve({}));
  const view = mockViews.at(-1) as MockView;
  await expect(settled(early as Promise<boolean>)).resolves.toBe(true);
  expect(view.moveStop).toHaveBeenLastCalledWith(true);
  expect(await ref.current?.previousSnippetStop()).toBe(true);
  expect(view.moveStop).toHaveBeenLastCalledWith(false);
  const event = { range: { start: 1, end: 2 }, hasPrevious: false, last: true };
  view.options.onSnippet?.(event);
  expect(first).toHaveBeenLastCalledWith(event);
  // Another function of the app needs no new options.
  const setOptions = jest.spyOn(view, 'setOptions');
  const second = jest.fn();
  await api.rerender(
    <CodeEditor ref={ref} completions onCompletionsChange={() => {}} onSnippetChange={second} />,
  );
  expect(setOptions).not.toHaveBeenCalled();
  view.options.onSnippet?.(null);
  expect(second).toHaveBeenLastCalledWith(null);
  await api.rerender(<CodeEditor ref={ref} completions onCompletionsChange={() => {}} />);
  expect(view.options.onSnippet).toBeUndefined();
});

test('onChangeText comes from the edit as a whole and not from each of its changes', async () => {
  const changed = jest.fn();
  const text = jest.fn();
  await render(<CodeEditor initialValue="ab" onChange={changed} onChangeText={text} />);
  await act(async () => mockCore.resolve({}));
  const view = mockViews.at(-1) as MockView;
  const change = { start: 0, removedLength: 0, inserted: 'x', origin: 'api', revision: 1 };
  view.options.onChange?.(change as never);
  view.options.onChange?.({ ...change, revision: 2 } as never);
  expect(changed).toHaveBeenCalledTimes(2);
  expect(text).not.toHaveBeenCalled();
  view.options.onText?.();
  expect(text.mock.calls).toEqual([['ab']]);
});

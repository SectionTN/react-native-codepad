---
title: Events
description: The callback props, what each one receives and when it's called.
sidebar_position: 2
---

The component wraps each callback once, so an inline arrow function is fine. The payload types are on the [types page](/reference/types/).

## `onReady`

`() => void`. Called once, after the first draw with `initialValue` applied. You can call the ref methods from here on. A call before it works on an empty document.

## `onChange`

`(e: ChangeEvent) => void`. Called once for each change, including each update of a word the keyboard is still composing. The event says that the text from `start` to `end` was replaced with `text`. `revision` grows by one with each change. `origin` is `input` for the keyboard, the edit menu, `indent()`, `outdent()` and the toolbar input methods. It's `api` for `setText()`, `replaceRange()`, `insertText()`, `cut()`, `paste()`, `replaceCurrent()` and `replaceAll()`, and `undo` or `redo` for the history.

## `onChangeText`

`(text: string) => void`. Called with the whole document once after each edit, also when the edit makes several changes, as `replaceAll()` does. It copies the document on every edit, so use `onChange` for large documents.

## `onSelectionChange`

`(s: SelectionChangeEvent) => void`. Called when the selection changes, with its anchor and head in UTF-16 code units and the revision of the text. It's called at most once per frame.

## `onScroll`

`(e: ScrollEvent) => void`. Called when the editor scrolls, with the scroll offset and the content size, without the insets. It's called at most once per frame.

## `onFocus` and `onBlur`

`() => void`. Called when the editor gains or loses focus: after a tap, `focus()`, `blur()`, or the keyboard closing.

## `onContentSizeChange`

`(e: ContentSizeEvent) => void`. Called with the size at which nothing scrolls, `contentInsets` included. It's called after a draw in which that size changed, at most once per frame, and a first time before `onReady`. With `softWrap` on, the value settles over a few frames as the editor measures the lines. The height doesn't include the keyboard that `avoidKeyboard` adds. See [nested in a ScrollView](/guides/nested-scroll/).

## `onGapLayout`

`(e: GapLayoutEvent) => void`. Called after a draw in which a gap appeared, moved or was removed, scrolling included, and once after the first array with gaps is applied. `gaps` lists every gap sorted by line, in the same coordinates as `getCursorRect()`. Place a note view from it, as the [decorations guide](/guides/decorations/#a-note-under-a-line) shows.

## `onCompletionsChange`

`(e: CompletionsEvent | null) => void`. Called when the list of suggestions opens, changes or moves, at most once per frame, and with `null` when it closes. It needs the [`completions`](/reference/props/#completions) prop.

Use it to draw the list yourself. Set `display` to `none`, so the editor doesn't draw its own. The list then opens only while this handler is set. This example shows it under the word:

```tsx
const editor = useRef<CodeEditorRef>(null);
const [list, setList] = useState<CompletionsEvent | null>(null);

return (
  <View style={{ flex: 1 }}>
    <CodeEditor
      ref={editor}
      style={{ flex: 1 }}
      language="javascript"
      completions={{ display: 'none' }}
      onCompletionsChange={setList}
    />
    {list && (
      <ScrollView
        keyboardShouldPersistTaps="always"
        style={{
          position: 'absolute',
          left: list.rect.x,
          top: list.rect.y + list.rect.height,
          width: 220,
          maxHeight: 160,
          backgroundColor: 'white',
        }}
      >
        {list.items.map((item, index) => (
          <Pressable
            key={`${item.label} ${item.detail}`}
            onPress={() => editor.current?.acceptCompletion(index)}
            style={{ padding: 8, backgroundColor: index === list.selected ? '#dbeafe' : 'white' }}
          >
            <Text>{item.label}</Text>
          </Pressable>
        ))}
      </ScrollView>
    )}
  </View>
);
```

`rect` is where the word starts, in the editor's own coordinates, the same as `getCursorRect()`. The list in the example uses it as is because the editor fills their shared parent. The event comes again when the word moves on the screen, for example when the user scrolls. `items` is then the same array as before, so a memoized list doesn't render its rows again.

`items` holds at most 100 suggestions, and `total` says how many there are. With `display: 'none'` the keys move the highlight inside these 100. In a list the editor draws, they reach every suggestion.

An item from your provider is the same object it returned. Put what you need later in its `data` field, such as an id or a link to the documentation, and read it back from the item.

Set `keyboardShouldPersistTaps` on every `ScrollView` around your list. Without it, the first tap closes the keyboard and the list with it.

`showCompletions()` and its keys open the list even when there is nothing to show yet:

- While your provider works, `loading` is `true` and `items` can be empty, from the first frame. Wait about 300 ms before you show a loading row, so it doesn't flash when the answer is fast.
- When nothing was found, `loading` is `false` and `items` is empty. Show "No suggestions" or a similar text. The next key closes the list, unless it shortens the word, as Backspace does. The editor then asks your provider again.

## `onSnippetChange`

`(e: SnippetEvent | null) => void`. Called when the user accepts a suggestion with [placeholders](/reference/types/#placeholders), types in one or goes to another one, at most once per frame. It's called with `null` once, when the user is done with them. It needs the `completions` prop.

With a hardware keyboard, Tab goes to the next placeholder, Shift+Tab goes back and Escape leaves them. Above the on-screen keyboard, the editor shows a button that goes to the next one. With `display: 'none'` it shows no button, so show your own while the event isn't `null`:

```tsx
const editor = useRef<CodeEditorRef>(null);
const [snippet, setSnippet] = useState<SnippetEvent | null>(null);

return (
  <View style={{ flex: 1 }}>
    <CodeEditor
      ref={editor}
      style={{ flex: 1 }}
      completions={{ display: 'none', provider }}
      onCompletionsChange={setList}
      onSnippetChange={setSnippet}
    />
    {snippet && (
      <Button
        title={snippet.last ? 'Done' : 'Next'}
        onPress={() => editor.current?.nextSnippetStop()}
      />
    )}
  </View>
);
```

The placeholders also end when the editor loses focus, when the caret goes outside of them, and when `setText()` replaces the document.

An edit in a placeholder can change others with the same number, which moves the text behind them. When a toolbar button puts text in and then moves the caret, wait for the edit and count from the new selection:

```ts
await editor.current.insertText('()');
const { head } = editor.current.getSelection();
await editor.current.setSelection({ anchor: head - 1, head: head - 1 });
```

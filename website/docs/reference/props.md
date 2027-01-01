---
title: Props
description: Every prop of CodeEditor with its type, its default and what it does.
sidebar_position: 1
---

`CodeEditor` takes every React Native `ViewProps` plus the props in the following tables. `style` sizes the editor as it sizes any other view. The editor ignores padding in `style`, and `contentInsets` is the padding instead. The callbacks are on the [events page](/reference/events/).

## Document

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `initialValue` | `string` | `''` | Sets the initial text of the editor. It is read once, so use `setText()` to replace the document later. |
| `language` | `string` | undefined | The id of an installed [language package](/reference/languages/). Without the package the editor shows plain text. |
| `readOnly` | `boolean` | `false` | Makes the editor read only: no keyboard, and the toolbar methods that type or delete do nothing. Selection, copy and search still work. |

## Appearance

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `theme` | `Theme` | `githubLight` | Sets the editor's colors. The prop is compared by reference, so define the object outside your component. See [theme tokens](/reference/theme-tokens/). |
| `fontFamily` | `string` | `monospace` on Android, `Menlo` on iOS, the system monospace font on the web | The font, by the name React Native's `Text` takes: an `expo-font` key such as `JetBrainsMono_400Regular`, a font linked with `react-native-asset` or a system family. iOS also takes a PostScript name. Load the font before the editor mounts. With an unknown name or a font that loads later, the editor draws the default. |
| `fontSize` | `number` | `14` | Sets the font size, in dp on Android, points on iOS and CSS pixels on the web. |
| `lineHeight` | `number` | `1.4` | Sets the line height as a multiple of `fontSize`. The row height is `round(fontSize * lineHeight)`. |
| `lineNumbers` | `boolean` | `true` | Shows the line number gutter. |
| `softWrap` | `boolean` | `false` | Wraps long lines to the editor's width. When it's off, long lines scroll sideways. |
| `highlightActiveLine` | `boolean` | `true` | Paints the line the caret is on. |
| `matchBrackets` | `boolean` | `true` | Paints the bracket pair at the caret. Brackets inside strings and comments are skipped. |
| `placeholder` | `string` | undefined | Shows this text while the document is empty. |

## Editing

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `tabSize` | `number` | `4` | Sets the width of one indentation level. Enter keeps the width a file already uses when it is smaller. |
| `insertSpaces` | `boolean` | `true` | Indents with spaces. When it's off, the editor indents with tabs. Enter follows the tabs or spaces the file already has. |
| `autoIndent` | `boolean` | `true` | Indents a new line the way its language does, and moves a line back when you type what closes its block, such as `}`, `end` or `else:`. A language without [indentation rules](/guides/languages/#indentation) keeps the indentation of the line before it and adds a level inside an open bracket. |
| `autoCloseBrackets` | `boolean` | `true` | Closes pairs as you type, skips over a closer you type yourself, wraps a selection, and removes an empty pair on Backspace. |
| `suggestions` | `Suggestions` | `'off'` | Controls what the keyboard offers. `off` asks for no suggestions. `forceOff` also makes most Android keyboards type each letter straight in, without an underlined word in progress. `on` allows suggestions and autocorrect. On iOS, `forceOff` is the same as `off`. |
| `autoFocus` | `boolean` | `false` | Focuses the editor and opens the keyboard when the editor first appears. |

## Scrolling and keyboard

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `scrollEnabled` | `boolean` | `true` | Lets the editor scroll up and down. When it's off, vertical drags go to a parent `ScrollView`, and lines wider than the editor still scroll sideways. |
| `contentInsets` | `ContentInsets` | All 0 | Adds space inside the scrollable area, in dp on Android, points on iOS and CSS pixels on the web. A bottom inset keeps the caret above a toolbar. |
| `textPadding` | `number` | `8` | The space between the text and the editor's left and right edges, inside `contentInsets`, in dp on Android, points on iOS and CSS pixels on the web. Set it to `0` to start the text exactly at `contentInsets.left`. |
| `avoidKeyboard` | `boolean` | `false` | Keeps the caret above the keyboard. A scrolling editor adds the keyboard overlap to its bottom inset on every frame of the keyboard animation, and an editor with `scrollEnabled` off scrolls the page around it instead. See the [keyboard guide](/guides/keyboard/). |
| `keyboardOffset` | `number` | `0` | Raises the keyboard's top by this much while the keyboard is up, in dp on Android, points on iOS and CSS pixels on the web. Use it to keep the caret above a toolbar that rides on the keyboard. It needs `avoidKeyboard`. |

## Decorations

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `decorations` | `Decoration[]` | undefined | Draws underlines, gaps under lines and line backgrounds. They follow edits until the next array arrives. See the [decorations guide](/guides/decorations/). |
| `decorationsRevision` | `number` | undefined | Gives the revision of the text the array was computed for, from `getRevision()` or `ChangeEvent.revision`. The editor moves the array through the edits made since then. Without it, the editor takes the array as computed for the current text. |

## Completions

The editor suggests words while you type. The [autocomplete guide](/guides/autocomplete/) shows how to add your own suggestions and how to change the list.

| Prop | Type | Default | Notes |
| --- | --- | --- | --- |
| `completions` | `boolean \| CompletionOptions` | `false` | Turns suggestions on. `true` suggests the names used in the file and the language's own words. Pass options to add your own suggestions, or to change how the list looks and when it opens. |

The list opens after two letters of a word, and closes when the word ends, when the editor loses focus and when the word scrolls out of view. The built-in words show only in code, never in a comment, a string or the text between two tags. A paste, an undo and a change your app makes never open the list. The editor suggests nothing when `readOnly` is on.

These keys work on the open list:

- Up, Down, Page Up and Page Down move the highlight. A strip has no highlight, so there these keys and Enter go to the text.
- Tab puts the highlighted item in, or the first item when none is highlighted.
- Enter on a hardware keyboard puts the highlighted item in, or makes a new line when you already typed that word in full. Enter on the on-screen keyboard always makes a new line. A browser on an iPhone or an iPad doesn't tell which keyboard is in use. There, Enter puts an item in only after you moved the highlight with the arrow keys.
- Escape closes the list until the next word.

Ctrl+Space opens the list at the caret. On a Mac, Option+Escape does the same.

### Options

| Option | Type | Default | Notes |
| --- | --- | --- | --- |
| `provider` | `CompletionProvider` | undefined | Adds your own suggestions, from a server or a list in your app. An inline function is fine. |
| `builtIn` | `boolean` | `true` | Suggests the names used in the file and the language's words. Turn it off to show only what `provider` returns. |
| `triggerCharacters` | `string[]` | `[]` | Lists single characters that ask `provider` right after they're typed, such as `'.'`. Right after one, the list shows only your provider's items. The built-in words join when the next word is long enough. A space counts only when it's typed on its own, and a newline never counts. |
| `minLength` | `number` | `2` | Sets how many letters open the list, from 1 to 20. |
| `display` | `CompletionDisplay` | `'auto'` | Chooses how the list shows. `strip` is a row of chips above the on-screen keyboard, or at the bottom of the window without one. `popup` is a list at the word. `auto` shows the strip while an on-screen keyboard is docked at the bottom, and the popup the rest of the time. With `none` the editor draws nothing, and your app draws the list from [`onCompletionsChange`](/reference/events/#oncompletionschange). |
| `labels` | `CompletionLabels` | English texts | Replaces the texts of the list and what a screen reader says about it. See [completion labels](/reference/types/#completion-labels). |

### Provider

The editor calls `provider` 100 ms after a word is long enough, and right away after a trigger character or `showCompletions()`. It filters that answer as you type more letters, and calls `provider` again when you delete some of them:

```tsx
const completions: CompletionOptions = {
  triggerCharacters: ['.'],
  provider: async ({ textBefore, signal }) => {
    const response = await fetch(`https://example.com/complete?text=${encodeURIComponent(textBefore)}`, { signal });
    const names: string[] = await response.json();
    return names.map((label) => ({ label, kind: 'function' }));
  },
};
```

- Return an array, a promise of one, or `null` for no suggestions. The editor reads the first 20,000 items.
- Return `{ items, incomplete: true }` when you cut the list short. The editor then calls `provider` again at the next letter.
- Pass `signal` to `fetch`. It's aborted when the word ends or a newer request replaces this one, and the editor ignores a late answer.
- When `provider` throws or rejects, the built-in words stay and a warning shows in development.
- Give every item a label. The editor leaves out an item without one, a range that ends before it starts and an extra edit without a text, and shows a warning in development.

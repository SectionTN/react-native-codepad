<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/SectionTN/react-native-codepad/main/.github/assets/codepad-banner-dark.png" />
  <img alt="React Native CodePad, a native code editor for React Native" src="https://raw.githubusercontent.com/SectionTN/react-native-codepad/main/.github/assets/codepad-banner-light.png" />
</picture>

[![npm](https://img.shields.io/npm/v/react-native-codepad?style=flat-square)](https://www.npmjs.com/package/react-native-codepad)
[![license](https://img.shields.io/npm/l/react-native-codepad?style=flat-square&label=license)](https://github.com/SectionTN/react-native-codepad/blob/main/LICENSE)

A native code editor for React Native. It runs one C++ core on Android, iOS and the web, drawn by a native view in Kotlin on Android and Swift on iOS and by the page in the browser, with tree-sitter highlighting and no WebView.

<picture>
  <source type="image/webp" srcset="https://raw.githubusercontent.com/SectionTN/react-native-codepad/main/.github/assets/codepad-showcase.webp" />
  <img alt="The example app on iOS and Android side by side: typing with highlighting, soft wrap and the font size slider, find and replace, and the theme switch" src="https://raw.githubusercontent.com/SectionTN/react-native-codepad/main/.github/assets/codepad-showcase.gif" />
</picture>

## Features

- Tree-sitter highlighting with one npm package per language, nineteen to pick from
- Selection handles, the edit menu, undo and redo, indentation from each language's grammar and auto closing brackets
- Autocomplete with the names in the file, the language's words and your own suggestions, as a strip above the keyboard or a popup at the word
- Find and replace with literal or regular expression queries and every match painted
- Hardware keyboards, a toolbar API and three themes that set a color for each kind of code, such as `keyword` or `string`
- An editor that follows the keyboard animation frame by frame
- Underlines, line tints and space under a line for your own view, kept on their text through every edit
- The same engine and the same test vectors on Android, iOS and the web

## Installation

```sh
npm install react-native-codepad react-native-nitro-modules react-native-codepad-lang-javascript
cd ios && pod install
```

Requirements:

- React Native 0.81+ with the New Architecture
- iOS 17+, with `platform :ios, '17.0'` in the Podfile
- Android 7.0+ (API 24)
- Expo: a development build or `npx expo prebuild` (Expo Go isn't supported)
- Web: React Native Web and `npx react-native-codepad web public`, as the [web guide](https://reactnativecodepad.pages.dev/guides/web/) shows
- One `react-native-codepad-lang-*` package for each language you highlight

## Usage

```tsx
import { useRef } from 'react';
import { CodeEditor, type CodeEditorRef, githubDark } from 'react-native-codepad';

const INITIAL = 'export const answer = 42;\n';

export function Screen() {
  const editor = useRef<CodeEditorRef>(null);
  return (
    <CodeEditor
      ref={editor}
      style={{ flex: 1 }}
      initialValue={INITIAL}
      language="javascript"
      theme={githubDark}
      onReady={() => console.log('lines', editor.current?.getLineCount())}
      onChange={(e) => console.log(e.origin, e.start, e.end, e.text)}
    />
  );
}
```

## API

`CodeEditor` takes the usual `View` props, plus the ones below. The [reference](https://reactnativecodepad.pages.dev/reference/props/) lists every prop, method, event and type.

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `initialValue` | `string` | `''` | Sets the initial text. It is read once, so use `setText()` to replace the document later. |
| `language` | `string` | undefined | The id of an installed language package. Without it the editor shows plain text. |
| `theme` | `Theme` | `githubLight` | The colors. `githubDark` and `oneDark` ship too, and a theme is a plain object you can write yourself. |
| `fontFamily` | `string` | `monospace` on Android, `Menlo` on iOS, the system monospace font on the web | The font, by the name React Native's `Text` takes, such as the `expo-font` key `JetBrainsMono_400Regular`. iOS also takes a PostScript name. Load the font before the editor mounts. An unknown name falls back to the default. |
| `fontSize` | `number` | `14` | Sets the font size. |
| `lineHeight` | `number` | `1.4` | A multiplier of the font size. |
| `softWrap` | `boolean` | `false` | Wraps long lines. Off means horizontal scrolling. |
| `lineNumbers` | `boolean` | `true` | Shows the line number gutter. |
| `highlightActiveLine` | `boolean` | `true` | Paints the line the caret is on. |
| `matchBrackets` | `boolean` | `true` | Paints the bracket pair at the caret. |
| `placeholder` | `string` | undefined | Text drawn while the document is empty. |
| `readOnly` | `boolean` | `false` | Hides the keyboard and refuses edits. Selection and copy keep working. |
| `autoCloseBrackets` | `boolean` | `true` | Closes pairs as you type and skips over a closer you type yourself. |
| `autoIndent` | `boolean` | `true` | Indents a new line the way its language does, and moves a line back when you type what closes its block, such as `}`, `end` or `else:`. |
| `insertSpaces` | `boolean` | `true` | Indents with spaces. Off indents with tabs. |
| `tabSize` | `number` | `4` | The width of one indentation level. |
| `suggestions` | `Suggestions` | `'off'` | `'on'` allows autocorrect. `'forceOff'` also makes most Android keyboards type each letter straight in, without an underlined word in progress. |
| `autoFocus` | `boolean` | `false` | Focuses the editor and shows the keyboard once the view is attached. |
| `scrollEnabled` | `boolean` | `true` | Off sends vertical drags to a parent `ScrollView`. Lines wider than the view still scroll sideways. |
| `contentInsets` | `ContentInsets` | all 0 | The padding inside the scrollable area. Style padding on the view is ignored. |
| `textPadding` | `number` | `8` | The space between the text and the editor's left and right edges, inside `contentInsets`. |
| `avoidKeyboard` | `boolean` | `false` | Keeps the caret above the keyboard. A scrolling editor adds the keyboard overlap to its bottom inset, and an editor with `scrollEnabled` off scrolls the page around it instead. |
| `keyboardOffset` | `number` | `0` | Raises the keyboard's top by this much while the keyboard is up, to keep the caret above a toolbar that rides on the keyboard. It needs `avoidKeyboard`. |
| `decorations` | `Decoration[]` | undefined | Underlines, gaps under lines and line backgrounds. They follow every edit until you pass a new array. |
| `decorationsRevision` | `number` | undefined | The revision the decorations were computed for, from `getRevision()`. The editor moves them through the edits made since then. |
| `completions` | `boolean \| CompletionOptions` | `false` | Suggests words while the user types. Pass options to add your own suggestions, as the [autocomplete guide](https://reactnativecodepad.pages.dev/guides/autocomplete/) shows. |
| `onReady` | `() => void` | | Called once after the first draw. Ref methods are valid from here. |
| `onChange` | `(event) => void` | | Called after every edit with the replaced range, the new text and its origin. |
| `onChangeText` | `(text) => void` | | Called with the full text after every edit. Prefer `onChange` on large documents. |
| `onSelectionChange` | `(selection) => void` | | Called when the caret or the selection moves. |
| `onFocus`, `onBlur` | `() => void` | | Called when the editor gains or loses focus. |
| `onScroll` | `(event) => void` | | Called with the scroll offset and the content size, at most once per frame. |
| `onContentSizeChange` | `(event) => void` | | Called when the content size changes, insets included. |
| `onGapLayout` | `(event) => void` | | Called with the position of every gap after a gap appears, moves or goes away. |
| `onCompletionsChange` | `(event) => void` | | Called with the list of suggestions when it changes, and with `null` when it closes. Use it to draw the list yourself. |
| `onSnippetChange` | `(event) => void` | | Called with the placeholder the user is in after accepting a suggestion that has some, and with `null` at the end. |

### Methods

| Method | Description |
| --- | --- |
| `getText()`, `getTextInRange(range)`, `getLine(index)`, `getLength()`, `getLineCount()` | Read the document synchronously on the JS thread. |
| `getSelection()`, `getRevision()`, `getCursorRect()`, `getVisibleLines()` | Read the selection, the revision, the caret rectangle and the lines on screen. |
| `getGapRect(line)` | Read the position of the gap under a line, or `null` when the line has none. |
| `offsetToPosition(offset)`, `positionToOffset(position)` | Convert between UTF-16 offsets and 0-based lines and columns. |
| `canUndo()`, `canRedo()`, `isFocused()` | Report whether there is an edit to undo or redo and whether the editor has focus. |
| `setText(text)`, `replaceRange(range, text)`, `insertText(text)` | Change the document. Each resolves once the edit is applied. |
| `setSelection(selection)`, `selectAll()`, `scrollToLine(line)`, `revealSelection()` | Move the selection and the viewport. |
| `undo()`, `redo()`, `indent()`, `outdent()`, `cut()`, `copy()`, `paste()` | The edit menu, from JavaScript. |
| `moveCaret(direction)`, `typeText(text)`, `deleteBackward()`, `deleteForward()` | The toolbar API. Each goes through the same path as the keyboard. |
| `setSearch(query)`, `findNext()`, `findPrevious()`, `replaceCurrent(text)`, `replaceAll(text)`, `clearSearch()` | Search, with the match count and the painted matches. |
| `showCompletions()`, `hideCompletions()`, `selectCompletion(index)`, `acceptCompletion(index)` | Open, close and use the list of suggestions. |
| `nextSnippetStop()`, `previousSnippetStop()` | Move between the placeholders of an accepted suggestion. |
| `focus()`, `blur()` | Show or hide the keyboard. |

## Coding agents

The CodePad skill gives coding agents such as Claude Code, Codex and Cursor the API and its pitfalls:

```sh
npx skills add SectionTN/react-native-codepad
```

The docs are also available as plain text in [`llms-full.txt`](https://reactnativecodepad.pages.dev/llms-full.txt). The [AI coding agents guide](https://reactnativecodepad.pages.dev/guides/ai-agents/) has the details.

## Roadmap

- [x] 0.1: Android and iOS, fifteen languages, search, themes, the keyboard follower
- [x] 0.1.3 and 0.1.4: text padding, one font name for both platforms and horizontal scroll in a ScrollView
- [x] 0.1.6: decorations (underlines, space under a line and line backgrounds)
- [x] 0.1.7: PHP and SQL language packages
- [x] 0.2: the web, through React Native Web
- [x] 0.2.1: indentation from each language's grammar
- [ ] Autocomplete and an LSP client
- [ ] Code folding and a minimap
- [ ] Multiple cursors, diagnostics, font ligatures and bidi editing
- [ ] 1.0: First stable release

## Contributing

See the [contributing guide](https://github.com/SectionTN/react-native-codepad/blob/main/CONTRIBUTING.md). Questions and ideas go to [Issues](https://github.com/SectionTN/react-native-codepad/issues).

## License

MIT. Each language package includes the license of its grammar and its queries.

---

<p align="center">Made by <a href="https://github.com/SectionTN">SectionTN</a></p>

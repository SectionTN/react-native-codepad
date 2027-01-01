---
title: Types
description: The TypeScript types the package exports.
sidebar_position: 4
---

`react-native-codepad` exports the types below. Offsets count UTF-16 code units. Lines and columns start at 0, and a range includes its start but excludes its end. Sizes and positions are in dp on Android and points on iOS.

| Type | Shape | Notes |
| --- | --- | --- |
| `Range` | `{ start: number; end: number }` | The range includes `start` and excludes `end`. |
| `Selection` | `{ anchor: number; head: number }` | `anchor` is the fixed end of the selection, and `head` is the caret. |
| `Position` | `{ line: number; column: number }` | A line and a column, both counted from 0. |
| `Rect` | `{ x: number; y: number; width: number; height: number }` | A rectangle in the editor view's own coordinates. |
| `ContentInsets` | `{ top?: number; bottom?: number; left?: number; right?: number }` | The space inside the scrollable area on each side. |
| `ScrollEvent` | `{ x: number; y: number; contentWidth: number; contentHeight: number }` | The scroll offset and the content size, without the insets. |
| `SelectionChangeEvent` | `Selection & { revision: number }` | The selection and the revision of the text it belongs to. |
| `ChangeOrigin` | `'input' \| 'api' \| 'undo' \| 'redo'` | Where a change came from. |
| `ChangeEvent` | `{ start: number; end: number; text: string; origin: ChangeOrigin; revision: number }` | The text from `start` to `end` was replaced with `text`. |
| `ContentSizeEvent` | `{ width: number; height: number }` | The size at which nothing scrolls, insets included. |
| `CaretDirection` | `'left' \| 'right' \| 'wordLeft' \| 'wordRight' \| 'lineStart' \| 'lineEnd' \| 'documentStart' \| 'documentEnd' \| 'up' \| 'down' \| 'pageUp' \| 'pageDown'` | The directions `moveCaret()` takes. |
| `Suggestions` | `'off' \| 'forceOff' \| 'on'` | The values of the `suggestions` prop. |
| `SearchQuery` | `{ text: string; regex?: boolean; caseSensitive?: boolean; wholeWord?: boolean }` | Regular expressions behave the same on both platforms. The replacement text is used as is, with no `$1` groups. |
| `SearchHit` | `{ index: number; total: number }` | `index` is the position of the selected match, counted from 0, out of `total` matches. |
| `Decoration` | `{ kind: 'underline'; range: Range; color: string; style?: 'solid' \| 'wavy'; thickness?: number; offset?: number } \| { kind: 'gap'; line: number; rows: number } \| { kind: 'lineBackground'; line: number; color: string }` | One item of the `decorations` prop. An underline is solid, 1 dp thick and 2 dp below the baseline by default. A gap is `rows` rows tall under its line. |
| `GapLayoutEvent` | `{ gaps: { line: number; rect: Rect }[] }` | Every gap with its rectangle, sorted by line. |
| `CompletionOptions` | See [completion options](/reference/props/#options). | The value of the `completions` prop when it isn't a boolean. |
| `CompletionProvider` | `(request: CompletionRequest) => CompletionAnswer \| Promise<CompletionAnswer>` | Returns your own suggestions for a word. |
| `CompletionAnswer` | `Completion[] \| { items: Completion[]; incomplete?: boolean } \| null \| undefined` | `incomplete` asks the provider again at the next letter. |
| `CompletionRequest` | See [completion request](#completion-request). | The word your provider gets, and what stands around it. |
| `Completion` | See [completion](#completion). | One suggestion. |
| `CompletionKind` | `'function' \| 'method' \| 'variable' \| 'constant' \| 'property' \| 'class' \| 'type' \| 'module' \| 'keyword' \| 'snippet' \| 'text'` | What a suggestion stands for. The list shows a letter in a color for each kind except `text`, and your own list can show an icon. |
| `CompletionDisplay` | `'auto' \| 'popup' \| 'strip' \| 'none'` | The values of the [`display`](/reference/props/#options) option. |
| `CompletionLabels` | See [completion labels](#completion-labels). | The texts of the list. |
| `CompletionsEvent` | `{ items: Completion[]; total: number; selected: number; range: Range; rect: Rect; loading: boolean }` | The open list. `items` holds the first 100 of `total` suggestions. `selected` is the index of the highlighted suggestion among all `total` of them, or `-1`. While your app draws the list, the keys keep it inside `items`. `range` is the word that accepting an item replaces, and `rect` is where that word starts, in the editor's own coordinates. `loading` is `true` while your provider works. |
| `SnippetEvent` | `{ range: Range; hasPrevious: boolean; last: boolean }` | The placeholder the user is in. `range` grows with the text typed in it. `hasPrevious` is `false` on the first one. `last` is `true` when `nextSnippetStop()` goes to the end of the suggestion. |
| `TokenStyle` | `string \| { color: string; bold?: boolean; italic?: boolean }` | A color string is the short form of `{ color }`. |
| `Theme` | See [theme tokens](/reference/theme-tokens/). | |
| `PopupColors` | See [popup colors](/reference/theme-tokens/#popup-colors). | The colors of the list, in the `popup` key of a theme. |
| `CodeEditorProps` | See [props](/reference/props/). | It extends React Native `ViewProps`. |
| `CodeEditorRef` | See [methods](/reference/methods/). | |

Colors take `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()` and `rgba()`. A theme color that doesn't parse paints magenta on Android and logs a warning. On iOS an editor color that doesn't parse takes the matching `githubLight` color, a token color takes the `githubLight` text color, and nothing is logged. A decoration whose color doesn't parse is dropped on both platforms.

The `Codepad` object has one method, `availableLanguages(): string[]`, which returns the language ids installed in the app.

`configureWeb({ assetsUrl }: { assetsUrl?: string }): void` sets the address the web editor loads its files from, `/codepad/` by default. It does nothing on Android and iOS. The [web guide](/guides/web/) explains when to call it.

## Completion

| Field | Type | Notes |
| --- | --- | --- |
| `label` | `string` | The text the list shows. It's the only required field. |
| `insertText` | `string` | The text put in when the item is accepted. It's the label by default. |
| `kind` | `CompletionKind` | What the item stands for. It's `text` by default. The editor sets it on its own words too, and a later version can tell more kinds apart. |
| `detail` | `string` | A short note to show next to the label, such as a type or a module. Items that share a label show separately when their details differ. |
| `filterText` | `string` | The text the typed letters are compared with. It's the label by default. |
| `sortText` | `string` | The text that orders items which match equally well. It's the label by default. |
| `range` | `Range` | The text the item replaces. It's the typed word by default. The range must contain the caret of the request, or the typed word is replaced. |
| `extraEdits` | `{ range: Range; text: string }[]` | Other changes made in the same undo step, such as an import line. A change that overlaps the word or another change is left out. |
| `snippet` | `boolean` | Says that `insertText` holds [placeholders](#placeholders). It's `false` by default, and the text is then put in exactly as you wrote it. |
| `data` | `unknown` | Your own data. The editor never reads it, and `onCompletionsChange` gives it back on the same item. |

Give ranges as offsets in the text the request was made for. The editor moves them through what you typed since then.

### Placeholders

With `snippet: true`, `insertText` can mark the parts the user fills in. Accepting the item selects the first one, and Tab goes to the next:

```ts
const loop: Completion = {
  label: 'for',
  kind: 'snippet',
  insertText: 'for (const ${1:item} of ${2:items}) {\n\t$0\n}',
  snippet: true,
};
```

| Syntax | Notes |
| --- | --- |
| `$1`, `${1:name}` | Marks a placeholder, which can start with a text. Tab follows the numbers. Placeholders with the same number change together as the user types. |
| `${1\|one,two\|}` | Marks a placeholder that starts with the first text of the list. |
| `$0` | Marks where the caret goes after the last placeholder. It's the end of the text by default. |
| `\$` | Writes a dollar sign. |

A new line takes the indentation of the line the item goes into. Write a tab for each deeper level. The editor puts in a tab or spaces for it, as the lines around it have them.

## Completion labels

Every label is optional, and a missing one is in English.

| Field | Type | Notes |
| --- | --- | --- |
| `loading` | `string` | Shows while a list opened by `showCompletions()` or its keys waits for your provider. It's `Loading suggestions` by default. |
| `empty` | `string` | Shows when such a list found nothing. It's `No suggestions` by default. |
| `count` | `(n: number) => string` | Returns what a screen reader says when the list opens, such as `5 suggestions`. The editor calls it for 1 to 100. For a longer list it puts the real number in place of the `100` in that text. |
| `kinds` | `Partial<Record<CompletionKind, string>>` | Gives the word a screen reader says for the kind of a suggestion, such as `function`. It says nothing for `text` by default. |
| `next` | `string` | Names the button above the on-screen keyboard that goes to the next placeholder. It's `Next` by default. |
| `done` | `string` | Names that button on the last placeholder. It's `Done` by default. |

## Completion request

| Field | Type | Notes |
| --- | --- | --- |
| `word` | `string` | The letters of the word in front of the caret, which are the ones to compare your items with. It's empty right after a trigger character. |
| `range` | `Range` | Where the whole word is, with the letters behind the caret. Accepting an item replaces all of it. |
| `position` | `Position` | The line and column of the caret. |
| `textBefore` | `string` | The caret's line up to the caret. |
| `language` | `string` | The language at the caret, such as `css` inside a `<style>` tag of an HTML file. It's empty when the editor shows plain text. |
| `inside` | `'code' \| 'string' \| 'comment' \| 'text'` | What the caret stands in. `text` is the text between two tags or in a Markdown paragraph. |
| `reason` | `'typing' \| 'character' \| 'manual'` | What made the editor ask. `typing` is a word that's long enough, `character` is a trigger character, and `manual` is `showCompletions()` or its keys. |
| `revision` | `number` | The revision of the text, as `getRevision()` returns it. |
| `signal` | `AbortSignal` | It's aborted when nobody waits for the answer anymore. |

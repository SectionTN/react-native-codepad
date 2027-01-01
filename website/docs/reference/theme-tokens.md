---
title: Theme tokens
description: Every value of the three shipped themes.
sidebar_position: 5
---

A `Theme` holds eleven editor colors plus `tokens`, which maps the names the highlighter gives each piece of code, such as `keyword` or `string`, to a `TokenStyle`. An optional `popup` changes the colors of the suggestion list. CodePad ships with three themes: `githubLight` (the default), `githubDark` and `oneDark`. The [themes guide](/guides/themes/) explains the lookup and shows a custom theme.

## Editor colors

| Key | githubLight | githubDark | oneDark |
| --- | --- | --- | --- |
| `background` | #ffffff | #0d1117 | #282c34 |
| `foreground` | #1f2328 | #e6edf3 | #abb2bf |
| `gutterBackground` | #ffffff | #0d1117 | #282c34 |
| `gutterForeground` | #8c959f | #6e7681 | #4b5263 |
| `gutterActiveForeground` | #1f2328 | #e6edf3 | #abb2bf |
| `activeLine` | #f6f8fa | #161b22 | #2c313c |
| `selection` | #0969da33 | #388bfd66 | #3e4451 |
| `cursor` | #1f2328 | #e6edf3 | #528bff |
| `matchingBracket` | #1f232833 | #3fb95059 | #3e445199 |
| `searchMatch` | #ffd33d66 | #9e6a0366 | #e5c07b55 |
| `searchMatchActive` | #ffb70099 | #d2992299 | #e5c07b99 |

The editor draws `selection`, `matchingBracket`, `searchMatch` and `searchMatchActive` under the text, and the selection over the search matches. `cursor` colors the caret and the selection handles on both platforms.

## Popup colors

The list of the [`completions`](/reference/props/#completions) prop, as a strip or as a popup, takes its colors from the theme. The `popup` key replaces some of them. Every key is optional.

| Key | Notes |
| --- | --- |
| `background` | Fills the list. By default it's the editor's `background`, a little closer to `foreground`. |
| `foreground` | Colors the names. |
| `detail` | Colors the note at the end of a row. |
| `border` | Colors the edge of the list. |
| `match` | Colors the letters the user typed, which are also bold. By default it's the color of functions. |
| `selected` | Fills the highlighted row. By default it's `selection`. |
| `selectedForeground` | Colors the names on the highlighted row. |

When a default color is hard to read on its row, the editor picks one that isn't. A color you give is used as it is. Only on the highlighted row, `foreground`, `detail` and `match` give way to a color that can be read there.

## Token keys

The keys are the names the language packages give each piece of code. When a theme has no entry for a name, the editor drops the name's last part and tries again, and it uses `foreground` when nothing matches. The built-in themes have a color for every name the [language packages](/reference/languages/) produce.

| Key | githubLight | githubDark | oneDark |
| --- | --- | --- | --- |
| `attribute` | #0550ae | #79c0ff | #d19a66 |
| `boolean` | #0550ae | #79c0ff | #d19a66 |
| `character` | #0a3069 | #a5d6ff | #98c379 |
| `comment` | #59636e italic | #8b949e italic | #5c6370 italic |
| `constant` | #0550ae | #79c0ff | #d19a66 |
| `constant.builtin` | #0550ae | #79c0ff | #d19a66 |
| `constructor` | #8250df | #d2a8ff | #61afef |
| `function` | #8250df | #d2a8ff | #61afef |
| `function.builtin` | #8250df | #d2a8ff | #61afef |
| `function.call` | #8250df | #d2a8ff | #61afef |
| `function.method` | #8250df | #d2a8ff | #61afef |
| `keyword` | #cf222e | #ff7b72 | #c678dd |
| `keyword.function` | #cf222e | #ff7b72 | #c678dd |
| `keyword.operator` | #cf222e | #ff7b72 | #c678dd |
| `keyword.return` | #cf222e | #ff7b72 | #c678dd |
| `label` | #cf222e | #ffa657 | #e5c07b |
| `markup.heading` | #0550ae bold | #79c0ff bold | #e06c75 bold |
| `markup.italic` | #1f2328 italic | #e6edf3 italic | #abb2bf italic |
| `markup.link` | #0a3069 | #a5d6ff | #61afef |
| `markup.list` | #59636e | #8b949e | #5c6370 |
| `markup.quote` | #59636e italic | #8b949e italic | #5c6370 italic |
| `markup.raw` | #0a3069 | #a5d6ff | #98c379 |
| `markup.strikethrough` | #1f2328 | #e6edf3 | #abb2bf |
| `markup.strong` | #1f2328 bold | #e6edf3 bold | #abb2bf bold |
| `markup.underline` | #1f2328 | #e6edf3 | #abb2bf |
| `module` | #953800 | #ffa657 | #e5c07b |
| `number` | #0550ae | #79c0ff | #d19a66 |
| `operator` | #cf222e | #ff7b72 | #56b6c2 |
| `property` | #0550ae | #79c0ff | #e06c75 |
| `punctuation` | #1f2328 | #e6edf3 | #abb2bf |
| `punctuation.bracket` | #1f2328 | #e6edf3 | #abb2bf |
| `punctuation.delimiter` | #1f2328 | #e6edf3 | #abb2bf |
| `string` | #0a3069 | #a5d6ff | #98c379 |
| `string.escape` | #0a3069 | #a5d6ff | #56b6c2 |
| `string.special` | #0a3069 | #a5d6ff | #98c379 |
| `tag` | #116329 | #7ee787 | #e06c75 |
| `tag.attribute` | #0550ae | #79c0ff | #d19a66 |
| `type` | #953800 | #ffa657 | #e5c07b |
| `type.builtin` | #953800 | #ffa657 | #e5c07b |
| `variable` | #1f2328 | #e6edf3 | #abb2bf |
| `variable.builtin` | #cf222e | #ffa657 | #e5c07b |
| `variable.member` | #0550ae | #79c0ff | #e06c75 |
| `variable.parameter` | #1f2328 | #e6edf3 | #e06c75 |

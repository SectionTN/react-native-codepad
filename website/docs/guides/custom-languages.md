---
title: Custom languages
description: Highlight a language CodePad doesn't ship, from your own tree-sitter grammar, without publishing it.
sidebar_position: 1.5
---

A custom language is a language package that you build from your own tree-sitter grammar, so the editor can highlight a language CodePad doesn't ship.

The package stays in your project. CodePad builds it from your grammar folder and doesn't publish it.

## Prepare the grammar

Run `tree-sitter generate` with tree-sitter 0.26 in your grammar folder. The command reads this layout:

```text
my-grammar/
  package.json          optional, gives the version and the author
  src/
    parser.c
    scanner.c           optional
    tree_sitter/
  queries/
    highlights.scm
    injections.scm      optional
    indents.scm         optional
    indent-triggers.txt optional
    completions.txt     optional
```

A scanner must be written in C, and every file it includes, directly or through a header, must be inside `src/`.

## Build the package

Run the command that ships with `react-native-codepad` from your app's root:

```sh
npx react-native-codepad language ./my-grammar
```

It writes the package to `modules/codepad-lang-<id>`, where `<id>` is the name in the parser's `tree_sitter_<id>` function. The package is private and `UNLICENSED`. Its peer dependency accepts the CodePad version that built it and any later release with the same minor version.

| Flag | Default | What it sets |
| --- | --- | --- |
| `--id <id>` | The parser's name | The value you pass to `language` |
| `--out <dir>` | `modules/codepad-lang-<id>` | The folder the package is written to |
| `--name <name>` | `codepad-lang-<id>` | The npm name in the package's `package.json` |

Run the command again after you change the grammar or its queries, and after you upgrade CodePad. It replaces the package it wrote before.

The command stops with a message, and doesn't write anything, when:

- the id doesn't start with a lowercase letter, or holds anything other than lowercase letters, digits and underscores
- the id is a Kotlin or Java keyword, or the id of a language CodePad ships
- the grammar has the name of a language CodePad ships, as a fork of one does (rename it in `grammar.js` and generate again)
- the highlights or injections query uses a predicate the editor can't run, or starts with an `; inherits:` line
- a line of `indent-triggers.txt` or `completions.txt` isn't in the format it needs
- the parser comes from a tree-sitter version the editor can't load (generate it again with tree-sitter 0.26)
- the scanner is C++ (`scanner.cc`), or a file in `src/` includes one from outside it
- the output folder exists and the command didn't write it

## Link it in your app

In an Expo app, autolinking picks up every package under `modules/`, and you don't add a dependency entry. In a bare React Native app, or if autolinking doesn't list the package, add it as a local dependency:

```json title="package.json"
{
  "dependencies": {
    "codepad-lang-mylang": "file:./modules/codepad-lang-mylang"
  }
}
```

Rebuild the app. On iOS, run `pod install` first.

:::caution
On Android, React Native reuses its autolinking result until a lockfile changes, so the first build after you add a folder to `modules/` can leave the package out. Delete `android/build/generated/autolinking/autolinking.json` once and build again.
:::

Pass the id to the editor:

```tsx
<CodeEditor language="mylang" />
```

`Codepad.availableLanguages()` lists the id once the rebuilt app is running.

## Queries

Each capture in `highlights.scm` takes the theme style of the same name, so `@keyword` paints in `keyword` and `@string.special` falls back to `string`. The [themes guide](/guides/themes/) lists the keys.

The editor runs `eq?`, `match?` and `contains?` with their `not-` and `any-` forms. It also runs `any-of?`, `kind-eq?`, `has-parent?` and `has-ancestor?` with their `not-` forms. `lua-match?` and `vim-match?` patterns are converted to `match?`.

A highlights query that references a node the grammar doesn't have makes the whole language fall back to plain text. Check each query against a sample file with `tree-sitter query queries/highlights.scm sample.mylang` before you build.

`injections.scm` can mark code inside your language as another installed language. Your language also shows up inside other languages: with the id `bash`, `graphql` or `cpp`, for example, it highlights the matching code blocks in Markdown.

## Indentation

With an `indents.scm`, Enter indents a new line by the blocks around it, and a line moves back when you type the word that closes its block. The file uses the captures of [nvim-treesitter's indent queries](https://github.com/nvim-treesitter/nvim-treesitter/blob/main/CONTRIBUTING.md#indents). For a language whose blocks start with `begin` and stop with `end`:

```scheme title="queries/indents.scm"
(block) @indent.begin

(block
  "end" @indent.branch @indent.end)
```

`@indent.branch` moves the line that starts with that word back one level. `@indent.end` marks where the block stops. A word with `@indent.end` alone stays where it is.

The grammar needs one node for each block, from the word that opens it to the word that closes it. Without block nodes, the editor can't tell how deep a line is.

The command reads the closing words from `src/grammar.json`, so generate the parser first. It also reads which word closes which, because a block you're still typing has no end yet.

If your scanner reads the keywords, `src/grammar.json` doesn't contain them, and you list them yourself. Each line holds columns split by a tab:

```text title="queries/indent-triggers.txt"
end	i
else	i
block_open	oi	end
```

- A word that closes or continues a block, then `i` if the language ignores its case.
- The node type of the word that opens a block, then `o` (or `oi` to ignore case), then the text that closes the block.

If the command can't use your `indents.scm`, it prints a warning and builds the package without indentation. Enter then keeps the indentation of the line before.

## Suggestions

With the [`completions`](/reference/props/#completions) prop, the editor suggests the names in the file and the words of your language. The command finds both by itself: the words in `src/grammar.json` and the names from `highlights.scm`. It writes a keyword that ignores case in lowercase.

Add a `completions.txt` to correct what it found, for example when your scanner reads the keywords. The columns are split by a tab:

```text title="queries/completions.txt"
Begin
End
size
names	identifier	function_name
signs	-
after	.	size
text	raw_text
```

- A line without a tab is a word to suggest, spelled as the editor puts it in. A word can start with a sign, such as `@media`, and then shows only after that sign.
- `names` lists the node types whose text is a name, such as a variable or a function.
- `signs` gives the characters a word can contain besides letters, digits and `_`, all in one column.
- `after` gives a sign that reaches into something, such as `.`, and the words that can follow it. The language's other words don't show there, and each word you list must be one of the language's words. Write one line per sign.
- `text` lists the node types that hold plain text, where the editor suggests nothing by itself.

The words and each of the four settings are separate parts. A part in your file replaces what the command found, and a part you leave out stays as found. A setting with nothing after the tab means none.

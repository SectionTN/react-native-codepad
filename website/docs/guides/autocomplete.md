---
title: Autocomplete
description: How to suggest words while the user types, add suggestions from your app or a language server, and change or replace the list.
sidebar_position: 4.5
---

Autocomplete lists words that fit what the user is typing. The editor finds them in the file and in its language, adds the ones your app returns and draws the list on Android, iOS and the web.

It's off by default. This turns it on:

```tsx
<CodeEditor language="javascript" completions />
```

The list opens after two letters. It shows the names used in the file and the language's own words, such as `const` in JavaScript or `def` in Python. In the prose of a Markdown file it shows only what your app adds.

## Strip and popup

On a phone, the list is a strip of chips above the on-screen keyboard. It takes one row, so most of the code stays visible. With a hardware keyboard or a floating one, the list is a popup at the word. The `display` option picks one of them for every keyboard:

```tsx
<CodeEditor completions={{ display: 'popup' }} />
```

Turn on [`avoidKeyboard`](/guides/keyboard/) with the strip. The caret then stays above the strip too, and with `keyboardOffset` the strip sits above your own toolbar.

## Your own suggestions

A provider is a function that returns suggestions for the word at the caret. This one knows the members of two names:

```tsx
const MEMBERS = new Map<string, Completion[]>([
  [
    'console',
    [
      { label: 'log', kind: 'method', detail: 'void' },
      { label: 'warn', kind: 'method', detail: 'void' },
    ],
  ],
  [
    'Math',
    [
      { label: 'max', kind: 'method', detail: 'number' },
      { label: 'PI', kind: 'constant', detail: 'number' },
    ],
  ],
]);

const completions: CompletionOptions = {
  triggerCharacters: ['.'],
  provider: ({ textBefore }) => {
    const owner = /(\w+)\.\w*$/.exec(textBefore)?.[1];
    return owner ? MEMBERS.get(owner) : null;
  },
};
```

`textBefore` is the line up to the caret. With the trigger character, the editor calls the provider right after a dot, and the list shows only your items there. Elsewhere your items come before the editor's own words when both match equally well. Set `builtIn` to `false` to show only yours.

A provider can also return a promise. The editor shows its own words at once and adds yours when the promise resolves. The [provider reference](/reference/props/#provider) explains when the editor asks again and how to cancel a request.

## Language servers

A language server answers with its own item format, so a provider has to map the fields. `send` stands for your connection's request function:

```ts title="languageServer.ts"
import type { Completion, CompletionKind, CompletionProvider } from 'react-native-codepad';
import {
  type CompletionItem,
  CompletionItemKind,
  type CompletionList,
  InsertTextFormat,
} from 'vscode-languageserver-types';

type Send = (method: string, params: object) => Promise<CompletionList | CompletionItem[] | null>;

const KINDS: Partial<Record<CompletionItemKind, CompletionKind>> = {
  [CompletionItemKind.Function]: 'function',
  [CompletionItemKind.Method]: 'method',
  [CompletionItemKind.Variable]: 'variable',
  [CompletionItemKind.Constant]: 'constant',
  [CompletionItemKind.Field]: 'property',
  [CompletionItemKind.Property]: 'property',
  [CompletionItemKind.Constructor]: 'method',
  [CompletionItemKind.EnumMember]: 'constant',
  [CompletionItemKind.Class]: 'class',
  [CompletionItemKind.Struct]: 'class',
  [CompletionItemKind.Interface]: 'type',
  [CompletionItemKind.Enum]: 'type',
  [CompletionItemKind.TypeParameter]: 'type',
  [CompletionItemKind.Module]: 'module',
  [CompletionItemKind.Keyword]: 'keyword',
  [CompletionItemKind.Snippet]: 'snippet',
};

export function fromServer(send: Send, uri: string): CompletionProvider {
  let incomplete = false;
  return async ({ position, range, word, reason, textBefore }) => {
    const answer = await send('textDocument/completion', {
      textDocument: { uri },
      position: { line: position.line, character: position.column },
      context:
        reason === 'character'
          ? { triggerKind: 2, triggerCharacter: textBefore.slice(-1) }
          : { triggerKind: incomplete ? 3 : 1 },
    });
    const list = Array.isArray(answer) ? { items: answer, isIncomplete: false } : answer;
    incomplete = list?.isIncomplete ?? false;
    if (!list) return null;
    const lineStart = range.start + word.length - position.column;
    const toCompletion = (item: CompletionItem): Completion => {
      const edit = item.textEdit;
      const place = edit && ('range' in edit ? edit.range : edit.insert);
      return {
        label: item.label,
        kind: item.kind && KINDS[item.kind],
        detail: item.detail,
        filterText: item.filterText,
        sortText: item.sortText,
        insertText: edit?.newText ?? item.insertText,
        snippet: item.insertTextFormat === InsertTextFormat.Snippet,
        range: place && {
          start: lineStart + place.start.character,
          end: lineStart + place.end.character,
        },
      };
    };
    return { items: list.items.map(toCompletion), incomplete };
  };
}
```

- Send the text to the server from `onChange`, so the server knows the newest text before the provider asks it.
- Put the server's `triggerCharacters` in the option of the same name.
- Set `snippetSupport` in your client's capabilities. Without it, a server sends no placeholders.
- This example leaves out `additionalTextEdits`, such as an import that comes with a name. To add them, turn their positions into offsets with `positionToOffset()` and pass them in `extraEdits`.
- Lines and columns count from 0 in UTF-16 units on both sides, which is the protocol's default.

## Placeholders

A suggestion can hold parts that the user fills in:

```ts
const loop: Completion = {
  label: 'for',
  kind: 'snippet',
  insertText: 'for (let ${1:i} = 0; $1 < ${2:count}; $1++) {\n\t$0\n}',
  snippet: true,
};
```

Accepting it selects the first part. Placeholders with the same number change together, so a new name for `i` goes into all three places. Tab goes to the next placeholder, and a button above the on-screen keyboard does the same. The [placeholder reference](/reference/types/#placeholders) lists the syntax.

## Colors

The list takes its colors from your theme. Add `popup` to a theme to change some of them:

```ts
const theme: Theme = {
  ...githubDark,
  popup: { background: '#161b22', selected: '#1f6feb', selectedForeground: '#ffffff' },
};
```

The [theme tokens page](/reference/theme-tokens/#popup-colors) lists the keys.

## Translation

The list shows a few English texts, and a screen reader says some more. Pass your own in `labels`:

```ts
const completions: CompletionOptions = {
  labels: {
    loading: 'Chargement',
    empty: 'Aucune suggestion',
    count: (n) => (n === 1 ? '1 suggestion' : `${n} suggestions`),
    kinds: { function: 'fonction', method: 'méthode', keyword: 'mot-clé' },
    next: 'Suivant',
    done: 'Terminé',
  },
};
```

The [label reference](/reference/types/#completion-labels) says where each one shows.

## Your own list

Set `display` to `none` to draw the list in React Native. The editor still finds the suggestions and handles the keys. Your app gets the items from [`onCompletionsChange`](/reference/events/#oncompletionschange), which has a complete example.

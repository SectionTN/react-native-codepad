import type { Completion, CompletionOptions, CompletionRequest } from 'react-native-codepad';
import type { Settings } from './settings';

const SCRIPTS = ['javascript', 'typescript', 'tsx'];

// Placeholders with the same number change together, and Tab or Next goes to the next one.
const SNIPPETS: Completion[] = [
  {
    label: 'for',
    detail: 'loop with an index',
    insertText: 'for (let ${1:i} = 0; $1 < ${2:count}; $1++) {\n\t$0\n}',
  },
  {
    label: 'forof',
    detail: 'loop over a list',
    insertText: 'for (const ${1:item} of ${2:items}) {\n\t$0\n}',
  },
  {
    label: 'asyncfn',
    detail: 'async function',
    insertText: 'async function ${1:name}(${2:params}) {\n\t$0\n}',
  },
  {
    label: 'try',
    detail: 'try and catch',
    insertText: 'try {\n\t$0\n} catch (${1:error}) {\n\tconsole.error($1);\n}',
  },
].map((item) => ({ ...item, kind: 'snippet', snippet: true }));

const method = (label: string, params: string, returns: string): Completion => ({
  label,
  kind: 'method',
  detail: returns,
  insertText: `${label}(\${1:${params}})$0`,
  snippet: true,
});

// What stands behind the dot of these names, as a language server would tell.
const MEMBERS = new Map<string, Completion[]>([
  ['console', ['log', 'warn', 'error'].map((name) => method(name, 'message', 'void'))],
  [
    'Math',
    [
      method('max', 'values', 'number'),
      method('min', 'values', 'number'),
      method('round', 'x', 'number'),
      { label: 'PI', kind: 'constant', detail: 'number' },
    ],
  ],
  [
    'job',
    [
      { label: 'id', kind: 'property', detail: 'number' },
      { label: 'run', kind: 'method', detail: 'Promise<T>', insertText: 'run()' },
      { label: 'status', kind: 'property', detail: 'Status' },
    ],
  ],
]);

export function provideCompletions({
  language,
  inside,
  textBefore,
}: CompletionRequest): Completion[] | null {
  if (!SCRIPTS.includes(language) || inside !== 'code') return null;
  // What stands in front of the dot, with nothing but the letters of a word behind it.
  const owner = /^(.*)\.\w*$/.exec(textBefore)?.[1];
  if (owner === undefined) return SNIPPETS;
  return MEMBERS.get(/\w+$/.exec(owner)?.[0] ?? '') ?? null;
}

/** The value of the editor's completions prop for a choice of the settings. */
export function completionsFor(list: Settings['list']): CompletionOptions | false {
  return (
    list !== 'off' && { display: list, triggerCharacters: ['.'], provider: provideCompletions }
  );
}

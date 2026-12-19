import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { indentTriggers } from './triggers.ts';

const languages = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const str = (value: string) => ({ type: 'STRING', value });
const sym = (name: string) => ({ type: 'SYMBOL', name });
const grammar = {
  rules: {
    else_clause: {
      type: 'SEQ',
      members: [str('else'), { type: 'FIELD', name: 'body', content: sym('block') }],
    },
    elif_clause: {
      type: 'SEQ',
      members: [str('elif'), sym('expression'), { type: 'PREC', value: 1, content: str(':') }],
    },
    block: { type: 'SEQ', members: [str('{'), str('}')] },
    keyword_end: { type: 'PATTERN', value: '[eE][nN][dD]' },
    word: { type: 'PATTERN', value: '[a-z]+' },
    loud: { type: 'PATTERN', value: 'end', flags: 'i' },
  },
};

test('a string literal under an end capture is a trigger', () => {
  assert.deepEqual(indentTriggers('(block "}" @indent.end)', null), ['}']);
});

test('a captured node gives the strings of its own rule, never those of the rules it names', () => {
  assert.deepEqual(indentTriggers('(else_clause) @indent.branch', grammar), ['else']);
});

test('an alternation gives each of its elements', () => {
  assert.deepEqual(indentTriggers('[ (elif_clause) (else_clause) ] @indent.branch', grammar), [
    ':',
    'elif',
    'else',
  ]);
});

test('wildcards, errors and begin captures give nothing', () => {
  assert.deepEqual(indentTriggers('(_) @indent.branch\n(ERROR) @indent.dedent', grammar), []);
  assert.deepEqual(indentTriggers('(else_clause) @indent.begin', grammar), []);
});

test('without the grammar only the literals count', () => {
  assert.deepEqual(indentTriggers('(else_clause) @indent.branch\n(x "end" @indent.end)', null), [
    'end',
  ]);
});

test('a pattern that spells one word in either case is a case-insensitive trigger', () => {
  assert.deepEqual(indentTriggers('(keyword_end) @indent.branch', grammar), ['end\ti']);
  assert.deepEqual(indentTriggers('(loud) @indent.branch', grammar), ['end\ti']);
  assert.deepEqual(indentTriggers('(word) @indent.branch', grammar), []);
});

test('quantifiers and a second capture between the node and the capture are skipped', () => {
  assert.deepEqual(indentTriggers('((else_clause)? @a @indent.dedent)', grammar), ['else']);
});

function cached(repo: string): string | null {
  const dir = path.join(languages, '.cache/git');
  const hit = existsSync(dir) ? readdirSync(dir).find((d) => d.startsWith(repo)) : undefined;
  const file = hit ? path.join(dir, hit, 'src/grammar.json') : null;
  return file && existsSync(file) ? file : null;
}

test('python closes blocks with its clause keywords and brackets', (t) => {
  const file = cached('tree-sitter__tree-sitter-python@');
  if (!file) return t.skip('no cached python grammar');
  const indents = readFileSync(path.join(languages, 'python/queries/python/indents.scm'), 'utf8');
  const set = indentTriggers(indents, JSON.parse(readFileSync(file, 'utf8')));
  for (const token of ['else', 'elif', 'except', 'finally', ':', ')', ']', '}']) {
    assert.ok(set.includes(token), `${token} in ${set.join(' ')}`);
  }
});

test('sql closes a block with a case-insensitive END', (t) => {
  const file = cached('DerekStride__tree-sitter-sql@');
  if (!file) return t.skip('no cached sql grammar');
  const indents = readFileSync(path.join(languages, 'sql/queries/sql/indents.scm'), 'utf8');
  const set = indentTriggers(indents, JSON.parse(readFileSync(file, 'utf8')));
  assert.ok(set.includes('end\ti'), set.join(' '));
});

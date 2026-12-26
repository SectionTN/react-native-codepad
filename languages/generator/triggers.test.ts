import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { indentPairs, indentTokens, indentTriggers } from './triggers.ts';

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

test('a string literal under a branch capture is a trigger, one that ends or dedents what follows is not', () => {
  assert.deepEqual(indentTriggers('(block "}" @indent.branch)', null), ['}']);
  const query = '(return "return" @indent.end) ("break") @indent.dedent';
  assert.deepEqual(indentTriggers(query, null), []);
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
  assert.deepEqual(indentTriggers('(else_clause) @indent.branch\n(x "end" @indent.branch)', null), [
    'end',
  ]);
});

test('a pattern that spells one word in either case is a case-insensitive trigger', () => {
  assert.deepEqual(indentTriggers('(keyword_end) @indent.branch', grammar), ['end\ti']);
  assert.deepEqual(indentTriggers('(loud) @indent.branch', grammar), ['end\ti']);
  assert.deepEqual(indentTriggers('(word) @indent.branch', grammar), []);
});

test('quantifiers and a second capture between the node and the capture are skipped', () => {
  assert.deepEqual(indentTriggers('((else_clause)? @a @indent.branch)', grammar), ['else']);
});

function cached(repo: string): string | null {
  const dir = path.join(languages, '.cache/git');
  const hit = existsSync(dir) ? readdirSync(dir).find((d) => d.startsWith(repo)) : undefined;
  const file = hit ? path.join(dir, hit, 'src/grammar.json') : null;
  return file && existsSync(file) ? file : null;
}

const seq = (...members: object[]) => ({ type: 'SEQ', members });
const optional = (member: object) => ({ type: 'CHOICE', members: [member, { type: 'BLANK' }] });

test('a wildcard first child gives the words its rule starts with, past what may be left out', () => {
  const g = {
    rules: {
      entry: seq(
        optional(sym('modifiers')),
        { type: 'CHOICE', members: [seq(str('case'), sym('pattern')), sym('default_keyword')] },
        str(':'),
      ),
    },
  };
  assert.deepEqual(indentTriggers('(entry . _ @indent.branch)', g), ['case', 'default']);
  assert.deepEqual(indentTriggers('(entry _ @indent.branch)', g), []);
});

test('a label gives its word, a head whose body is a rule of its own does not', () => {
  const g = {
    rules: {
      label: seq(str('case'), sym('value'), str(':'), {
        type: 'REPEAT',
        content: sym('statement'),
      }),
      loop: seq(str('while'), sym('value'), str(':'), sym('suite')),
    },
  };
  assert.deepEqual(indentTriggers('[(label) (loop)] @indent.begin', g), ['case']);
});

test('a bracket closes the token of its rule that holds its mirror', () => {
  const g = {
    rules: {
      cast: seq(str('('), sym('expression'), str('as'), sym('type'), str(')')),
      template: seq(str('${'), sym('expression'), str('}')),
      tail: seq(str('['), optional(sym('list')), str(']'), optional(str(';'))),
      statement: seq(str('do'), sym('body'), str(';')),
    },
  };
  assert.deepEqual(indentPairs(g, new Set()), ['${\to\t}', '(\to\t)', '[\to\t]']);
});

test('a word closes the last word before it when the indents query names it', () => {
  const g = {
    rules: {
      branch: seq(str('if'), sym('test'), str('then'), sym('body'), str('end')),
      precision: seq(str('double'), str('precision')),
      begin: seq(sym('keyword_begin'), sym('body'), sym('keyword_end')),
      keyword_begin: { type: 'PATTERN', value: '[bB][eE][gG][iI][nN]' },
      keyword_end: { type: 'PATTERN', value: '[eE][nN][dD]' },
    },
  };
  assert.deepEqual(indentPairs(g, new Set(['end', 'end\ti', 'precision'])), [
    'keyword_begin\toi\tend',
    'then\to\tend',
  ]);
  assert.deepEqual(indentPairs(g, new Set()), []);
  assert.deepEqual(indentTokens('[(branch "end" @indent.end) (keyword_end) @indent.end]', g), [
    'keyword_begin\toi\tend',
    'then\to\tend',
  ]);
});

test('a separator after the closer and a closer of two words still make a pair', () => {
  const g = {
    rules: {
      main: seq(str('Début'), sym('body'), str('Fin'), str(';')),
      choice: seq(sym('value'), str('if'), sym('test'), str('else'), sym('value')),
      function: seq(str('begin'), sym('body'), str('return'), sym('value'), str(';'), str('end')),
      loop: seq(str('Pour'), sym('range'), str('Faire'), sym('body'), str('Fin'), str('Pour')),
      atomic: seq(str('begin'), str('atomic'), sym('body'), str('end')),
    },
  };
  assert.deepEqual(indentPairs(g, new Set(['Fin', 'end', 'Pour', 'else'])), [
    'Début\to\tFin',
    'Faire\to\tFin Pour',
    'begin\to\tend',
  ]);
});

test('a word that opens a declaration of its own can be left out', () => {
  const query = '["init" "}"] @indent.branch';
  assert.deepEqual(indentTokens(query, null, ['init']), ['}']);
});

test('nothing inside one token opens or closes', () => {
  const path = { type: 'TOKEN', content: seq(str('<'), sym('name'), str('>')) };
  assert.deepEqual(indentPairs({ rules: { path } }, new Set()), []);
});

test('a hidden rule is read as part of the one that names it', () => {
  const g = {
    rules: { tag: seq(sym('_start'), str('/>')), _start: seq(str('<'), sym('name')) },
  };
  assert.deepEqual(indentPairs(g, new Set()), ['<\to\t/>']);
});

test('keywords in either case, accents included, keep their flag', () => {
  const word = (value: string, flags?: string) => ({ type: 'PATTERN', value, flags });
  const g = {
    rules: {
      debut: word('[dD][éÉ][bB][uU][tT]'),
      fin: word('(?i)fin_si'),
      label: seq(
        { type: 'ALIAS', named: false, value: 'case', content: word('case', 'i') },
        { type: 'CHOICE', members: [str(':'), str(';')] },
        { type: 'REPEAT', content: sym('statement') },
      ),
    },
  };
  assert.deepEqual(indentTriggers('[(debut) (fin)] @indent.branch (label) @indent.begin', g), [
    'case\ti',
    'début\ti',
    'fin_si\ti',
  ]);
});

test('the words a predicate compares a closing capture to are triggers', () => {
  const query = '((keyword) @indent.branch (#any-of? @indent.branch "FinSi" "Sinon"))';
  assert.deepEqual(indentTriggers(query, null), ['FinSi', 'Sinon']);
});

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

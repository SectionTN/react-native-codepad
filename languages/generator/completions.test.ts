import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { completionLines } from './completions.ts';
import { cacheDir, loadManifest } from './manifest.ts';

const languages = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lines = (id: string) =>
  readFileSync(path.join(languages, `${id}/queries/${id}/completions.txt`), 'utf8')
    .trimEnd()
    .split('\n');

test('every language that has keywords lists them', () => {
  const expected: Record<string, string> = {
    javascript: 'async await function return console Array JSON setTimeout constructor',
    typescript: 'keyof bigint NaN BigInt',
    tsx: 'Infinity clearInterval',
    python: 'def elif lambda print exec ValueError __init__ __main__',
    sql: 'select from where group auto_increment datetime2 count',
    php: 'function foreach endif true isset $this __construct __DIR__',
    java: 'class non-sealed @interface var String @Override',
    kotlin: 'fun when field listOf Unit',
    swift:
      'func else throws rethrows async #if #file #available @available @escaping defer Self Int @MainActor',
    c: 'size_t typedef #include #ifdef stdin static_assert #pragma __FILE__',
    css: 'nth-child not @media @font-face !important',
    rust: 'fn macro_rules! Some Self println! assert_eq! Vec',
    go: 'func append len',
    html: '!doctype',
    xml: 'DOCTYPE #PCDATA',
    yaml: 'false null true',
  };
  for (const [id, words] of Object.entries(expected))
    for (const word of words.split(' ')) assert.ok(lines(id).includes(word), `${id}: ${word}`);
});

test('a word that stands in one odd place only is not offered', () => {
  const unwanted: Record<string, string> = {
    html: 'doctype',
    swift: 'os arch file selector canImport getter: setter:',
    rust: 'expr tt block',
    kotlin: 'setparam receiver EmptyList',
    c: '__clang__ __clang_major__ __OBJC__',
    python: 'license WindowsError',
    javascript: 'InternalError',
    tsx: 'InternalError',
    php: 'real integer',
  };
  for (const [id, words] of Object.entries(unwanted))
    for (const word of words.split(' ')) assert.ok(!lines(id).includes(word), `${id}: ${word}`);
});

test('names come from the highlights query, so languages without identifiers have some', () => {
  const names = (id: string) => lines(id).find((l) => l.startsWith('names\t')) ?? '';
  assert.match(names('html'), /\ttag_name\b.*|\tattribute_name\b.*/);
  assert.match(names('css'), /\tproperty_name\b/);
  assert.match(names('php'), /\tname\b/);
  assert.match(names('xml'), /\tName\b/);
  assert.doesNotMatch(names('sql'), /keyword_/);
});

// The core reads only nodes without children, and a class_name holds an identifier except in :hover.
test('a css class is listed as the identifier it holds, a json key as nothing', () => {
  const names = lines('css').find((l) => l.startsWith('names\t')) ?? '';
  assert.match(names, /\tclass_name\b.*\tidentifier\b/);
  assert.deepEqual(lines('json'), ['false', 'null', 'true']);
});

test('a dash belongs to a css word and a dollar to a javascript one', () => {
  assert.ok(lines('css').includes('signs\t-') && lines('html').includes('signs\t-'));
  assert.ok(lines('yaml').includes('signs\t-') && lines('ini').includes('signs\t-'));
  assert.ok(lines('javascript').includes('signs\t$'));
  // With a dash, a-b would be one word in C.
  assert.ok(lines('c').includes('signs\t$'));
  assert.ok(!lines('python').some((l) => l.startsWith('signs')));
});

// Prose has no words to suggest, and the word after a code fence is no name for it.
test('markdown lists no word and no name, only where its prose is', () => {
  assert.deepEqual(lines('markdown'), ['text\tinline\tpipe_table_cell']);
});

const str = (value: string) => ({ type: 'STRING', value });
const pat = (value: string, flags?: string) => ({ type: 'PATTERN', value, flags });
const sym = (name: string) => ({ type: 'SYMBOL', name });
const seq = (...members: object[]) => ({ type: 'SEQ', members });
const choice = (...members: object[]) => ({ type: 'CHOICE', members });
const repeat = (content: object) => ({ type: 'REPEAT', content });
const token = (content: object) => ({ type: 'TOKEN', content });
const alias = (content: object, value: string, named = false) => ({
  type: 'ALIAS',
  content,
  value,
  named,
});
const BLANK = { type: 'BLANK' };
// A grammar whose first rule reaches the given ones.
const grammar = (rules: Record<string, object>) => ({
  rules: { file: repeat(choice(...Object.keys(rules).map(sym))), ...rules },
});

test('a piece of a token is not a word, a token that is one of several words gives them all', () => {
  const g = grammar({
    number: token(seq(str('0x'), str('ab'), pat('[0-9a-f]+'))),
    type: token(choice(str('size_t'), { type: 'PREC', value: 1, content: str('char') })),
  });
  assert.deepEqual(completionLines('', g), ['char', 'size_t']);
});

test('signs, quotes, single letters and numbers are not words', () => {
  const others = ['::', 'x', '__', '16', '2d', 'not in', 'u8"', '<![CDATA[', '&#x', 'a:b'];
  const g = grammar({ a: choice(...others.map(str)), b: str('let') });
  assert.deepEqual(completionLines('', g), ['let']);
});

test('a token keeps the signs around its word and the dash inside it', () => {
  const g = grammar({
    a: choice(str('@media'), str('macro_rules!'), str('non-sealed'), str('#endif')),
    b: alias(pat('#[ \\t]*include'), '#include'),
    c: pat('!([a-z]+)'),
    d: pat('@[mM][iI][xX]-[iI][nN]'),
  });
  const expected = ['!', '#endif', '#include', '@media', '@mix-in', 'macro_rules!', 'non-sealed'];
  assert.deepEqual(completionLines('', g), expected.slice(1));
});

test('a word with a sign behind it gives way to the bare one', () => {
  const g = grammar({ a: choice(str('return'), str('return@'), str('#if'), str('if')) });
  assert.deepEqual(completionLines('', g), ['#if', 'if', 'return']);
});

test('the built-ins a query names are words, spelled as it has them', () => {
  const query = `
    ((identifier) @function.builtin (#any-of? @function.builtin "len" "makeMap" "x" "&amp;"))
    ((identifier) @variable.builtin (#eq? @variable.builtin "self"))
    ((identifier) @type.builtin (#match? @type.builtin "^(int8|int16)$"))
    ((identifier) @constant.builtin (#match? @constant.builtin "^__[A-Z]+__$"))
    ((identifier) @constant.builtin (#match? @constant.builtin "^prefix"))
    ((identifier) @type.builtin (#match? @type.builtin "^(mixed|u[0-9]+)$"))
    ((identifier) @type.builtin (#not-any-of? @type.builtin "other"))
    ((identifier) @_name (#eq? @_name "loose"))
    ((identifier) @constant (#eq? @constant "plain"))`;
  const names = 'names\tidentifier';
  const expected = ['int16', 'int8', 'len', 'makeMap', 'self'];
  assert.deepEqual(completionLines(query, null), [...expected, names]);
  const g = grammar({ identifier: pat('[a-z]+'), a: str('len') });
  assert.deepEqual(completionLines(query, g), [...expected, names]);
});

test('a rule nothing reaches gives no word', () => {
  const g = { rules: { file: sym('used'), used: str('used'), old: str('leftover') } };
  assert.deepEqual(completionLines('', g), ['used']);
});

test('a comment that reads its own words is reached through the extras', () => {
  const g = { rules: { file: str('used'), pragma: str('region') }, extras: [sym('pragma')] };
  assert.deepEqual(completionLines('', g), ['region', 'used']);
});

test('an alias gives what the text spells, not the name the tree shows', () => {
  const g = grammar({
    copy: seq(str('copy'), alias(sym('_string'), 'filename')),
    kind: alias(str('static'), 'modifier', true),
    run: seq(str('run'), alias(sym('_word'), 'command'), alias(pat('#[a-z]+'), '#option')),
    _string: pat("'[^']*'"),
    _word: pat('[a-z]+'),
  });
  assert.deepEqual(completionLines('', g), ['copy', 'run', 'static']);
});

test('a rule that is an alias inside itself is read once', () => {
  const g = grammar({
    chain: choice(str('end'), seq(str('next'), alias(sym('chain'), 'link', true))),
  });
  assert.deepEqual(completionLines('', g), ['end', 'next']);
});

test('a word read in either case is written in lower case', () => {
  const g = grammar({
    a: alias(pat('foreach', 'i'), 'FOREACH'),
    b: pat('[aA][uU][tT][oO][__][iI][dD][22]'),
    c: pat('Größe'),
    d: pat('yes|no'),
    e: pat('[a-z]+'),
    f: pat('&(amp|lt|gt);'),
    g: alias(sym('_loop'), 'LOOP'),
    _loop: pat('loop', 'i'),
  });
  assert.deepEqual(completionLines('', g), ['Größe', 'auto_id2', 'foreach', 'loop', 'no', 'yes']);
});

test('a keyword only the scanner reads is spelled by its alias, its name or its keyword capture', () => {
  const g = grammar({
    a: alias(sym('_async_custom'), 'async'),
    b: choice(sym('_throws_keyword'), sym('where_keyword'), sym('_block_start_keyword')),
    c: seq(sym('else'), sym('newline'), alias(sym('_stop'), 'stop', true)),
    d: alias(sym('_catch_keyword'), 'clause', true),
    end_keyword: pat('[hH][aA][lL][tT]'),
    e: sym('string_fragment'),
  });
  const query =
    '[(else) (stop) (string_fragment)] @keyword.conditional (newline) @punctuation "x" @keyword';
  assert.deepEqual(completionLines(query, g), [
    'async',
    'catch',
    'else',
    'halt',
    'stop',
    'throws',
    'where',
  ]);
});

test('names are the node types captured as one, in every form but the built-in one', () => {
  const query = `
    (a) @variable
    [(b) (c)] @function.method.call @spell
    (list name: (d)? @type.definition)
    (e) @variable.builtin
    (keyword_f) @attribute
    (g) @string.special
    "h" @tag
    (_) @constant
    (i) @_tag
    ((j) @k (#any-of? @variable "x"))`;
  assert.deepEqual(completionLines(query, null), ['names\ta\tb\tc\td']);
});

test('a node that always has children gives way to the names right under it', () => {
  const g = grammar({
    class_name: seq(sym('identifier'), repeat(sym('escape'))),
    reference: seq(str('&'), sym('_target'), str(';')),
    _target: choice(sym('entity'), sym('path'), alias(sym('_plain'), 'plain', true)),
    path: seq(sym('entity'), str('/'), sym('entity')),
    text: seq(str('"'), sym('content'), str('"')),
    identifier: pat('[a-z_]+'),
    entity: pat('[a-z]+'),
    _plain: pat('[a-z]+'),
    escape: pat('\\\\.'),
    content: pat('[^"]+'),
  });
  const query = '(class_name) @type (reference) @constant (text) @property';
  assert.deepEqual(completionLines(query, g), ['names\tentity\tidentifier\tplain']);
});

test('a node written in two ways gives its type and the names under the one that has children', () => {
  const g = grammar({
    class_name: seq(sym('identifier'), repeat(sym('escape'))),
    pseudo: seq(str(':'), alias(sym('identifier'), 'class_name', true)),
    identifier: pat('[a-z]+'),
    escape: pat('\\\\.'),
  });
  assert.deepEqual(completionLines('(class_name) @type', g), ['names\tclass_name\tidentifier']);
});

test('a node written as a word or from parts gives its type and the names of the parts', () => {
  const g = grammar({
    name: choice(pat('[a-z]+'), seq(sym('identifier'), str('.'), sym('identifier'))),
    identifier: pat('[a-z]+'),
  });
  assert.deepEqual(completionLines('(name) @variable', g), ['names\tidentifier\tname']);
});

test('a name is found through the nodes that wrap it, also when they hold each other', () => {
  const g = grammar({
    name: sym('wrapper'),
    wrapper: choice(sym('identifier'), sym('group'), sym('quoted'), sym('path')),
    path: seq(sym('part'), repeat(seq(str('.'), sym('part')))),
    part: pat('[a-z]+'),
    group: seq(str('('), sym('wrapper'), str(')')),
    quoted: seq(str('<'), sym('_inner'), str('>')),
    _inner: choice(sym('entity'), sym('_plain'), sym('_inner')),
    _plain: pat('[a-z]+'),
    identifier: pat('[a-z]+'),
    entity: pat('[a-z]+'),
  });
  assert.deepEqual(completionLines('(name) @variable', g), ['names\tentity\tidentifier\tpart']);
});

test('the order of the captures in the query changes nothing', () => {
  const g = grammar({
    outer: sym('sum'),
    sum: seq(sym('_expr'), sym('size')),
    size: pat('[0-9]+'),
    group: sym('wrapper'),
    wrapper: sym('_paren'),
    _expr: choice(sym('identifier'), seq(sym('_expr'), str('+'), sym('_expr')), sym('_paren')),
    _paren: seq(str('('), sym('_expr'), str(')')),
    identifier: pat('[a-z]+'),
    first: seq(str('<'), sym('word'), str('>')),
    second: seq(str('<'), sym('other'), str('>')),
    word: sym('_word'),
    other: sym('_other'),
    _word: choice(pat('[a-z$]+'), sym('_other')),
    _other: choice(pat('[0-9]+'), sym('_word')),
  });
  const both = (a: string, b: string, lines: string[]) => {
    assert.deepEqual(completionLines(`(${a}) @variable (${b}) @variable`, g), lines);
    assert.deepEqual(completionLines(`(${b}) @variable (${a}) @variable`, g), lines);
  };
  assert.deepEqual(completionLines('(group) @variable', g), ['names\tidentifier']);
  both('outer', 'group', ['names\tidentifier']);
  assert.deepEqual(completionLines('(second) @variable', g), ['names\tother', 'signs\t$']);
  both('first', 'second', ['names\tother\tword', 'signs\t$']);
});

// Otherwise a call would list the names of everything its arguments can hold.
test('a node with several nodes inside is no wrapper', () => {
  const g = grammar({
    call: seq(sym('identifier'), sym('arguments')),
    arguments: seq(str('('), repeat(sym('argument')), str(')')),
    argument: seq(sym('size'), sym('unit')),
    identifier: pat('[a-z]+'),
    size: pat('[0-9]+'),
    unit: pat('[a-z]+'),
  });
  assert.deepEqual(completionLines('(call) @function', g), ['names\tidentifier']);
  assert.deepEqual(completionLines('(arguments) @function', g), []);
});

test('an alias of a choice renames each of its nodes', () => {
  const g = grammar({
    pair: seq(alias(choice(sym('identifier'), sym('_reserved')), 'key', true), str('=')),
    identifier: pat('[a-z]+'),
    _reserved: choice(str('get'), str('set')),
  });
  assert.deepEqual(completionLines('(key) @property', g), ['get', 'set', 'names\tkey']);
});

test('a node that has children only sometimes stays', () => {
  const g = grammar({
    simple: choice(sym('_plain'), str('data')),
    label: seq(sym('_plain'), choice(sym('mark'), BLANK)),
    marked: seq(sym('mark'), sym('_plain')),
    quoted: seq(str('@'), sym('_plain')),
    _plain: pat('[a-z]+'),
    mark: str('@'),
  });
  const query = '[(simple) (label) (scanned) (marked) (quoted)] @variable';
  assert.deepEqual(completionLines(query, g), ['data', 'names\tlabel\tscanned\tsimple']);
});

test('a sign needs every spelling of a name, and a pattern that takes nearly anything says nothing', () => {
  const g = grammar({
    name: pat('[a-z$][a-z$]*'),
    jsx: alias(sym('_jsx'), 'name', true),
    _jsx: pat('[a-z-]+'),
    value: pat('[^ ,]+'),
    // As in Swift, with a class JavaScript cannot read.
    odd: pat('[_\\p{XID_Start}&&[^0-9#*]](\\x{FE0F})?'),
  });
  assert.deepEqual(completionLines('(value) @variable (odd) @type', g), ['names\todd\tvalue']);
  assert.deepEqual(completionLines('(name) @variable (value) @tag', g), ['names\tname\tvalue']);
  const alone = grammar({ name: pat('[a-z$-]+') });
  assert.deepEqual(completionLines('(name) @variable', alone), ['names\tname', 'signs\t$-']);
  const escaped = grammar({ name: pat('[a-z\\_\\-]+') });
  assert.deepEqual(completionLines('(name) @variable', escaped), ['names\tname', 'signs\t-']);
});

test('the given signs win over the ones of the grammar', () => {
  const g = grammar({ name: pat('[a-z$]+') });
  assert.deepEqual(completionLines('(name) @variable', g), ['names\tname', 'signs\t$']);
  assert.deepEqual(completionLines('(name) @variable', g, { signs: '-' }), [
    'names\tname',
    'signs\t-',
  ]);
  assert.deepEqual(completionLines('(name) @variable', g, { signs: '' }), ['names\tname']);
});

// Following every use of a recursive rule makes an expression that grows with each operator.
test('a rule that holds itself is no name, however many operators it has', {
  timeout: 5000,
}, () => {
  const g = grammar({
    call: seq(sym('identifier'), str('('), sym('arguments'), str(')')),
    arguments: repeat(sym('_expr')),
    _expr: choice(
      sym('identifier'),
      ...['*', '/', '%', '<'].map((op) => seq(sym('_expr'), str(op), sym('_expr'))),
    ),
    identifier: pat('[a-z]+'),
  });
  assert.deepEqual(completionLines('(call) @function.call', g), ['names\tidentifier']);
});

test('hidden rules that hold each other are read once each', () => {
  const ids = Array.from({ length: 16 }, (_, k) => `_rule${k}`);
  const hidden = ids.map((id) => [id, choice(pat('[a-z]+'), ...ids.map(sym))] as const);
  const g = grammar({ value: choice(...ids.map(sym)), ...Object.fromEntries(hidden) });
  const start = performance.now();
  assert.deepEqual(completionLines('(value) @variable', g), ['names\tvalue']);
  assert.ok(performance.now() - start < 1000);
});

test('supertypes and inlined rules are no nodes of the tree', () => {
  const g = {
    ...grammar({
      target: seq(sym('expression'), str(';')),
      label: sym('plain'),
      expression: choice(sym('identifier'), sym('call')),
      call: seq(sym('identifier'), str('()')),
      identifier: pat('[a-z]+'),
      plain: pat('[a-z]+'),
    }),
    supertypes: ['expression'],
    inline: ['plain'],
  };
  const query = '(target) @variable (label) @label';
  assert.deepEqual(completionLines(query, g), ['names\tidentifier\tlabel']);
});

test('the words given for a grammar join its own', () => {
  const g = grammar({ a: str('if') });
  assert.deepEqual(completionLines('', g, { words: ['null', 'if'] }), ['if', 'null']);
});

test('a type listed as no name is left out, and its signs with it', () => {
  const g = grammar({ fence: pat('[a-z-]+') });
  assert.deepEqual(completionLines('(fence) @label', g, { notNames: ['fence'] }), []);
});

test('the types of prose are listed as given, and the grammar has to have them', () => {
  const g = grammar({ a: str('if'), prose: pat('[^<]+') });
  assert.deepEqual(completionLines('', g, { text: ['prose'] }), ['if', 'text\tprose']);
  assert.throws(() => completionLines('', g, { text: ['text'] }), /no node text/);
});

test('the words behind a member access are the given ones, or none behind the dot of a grammar', () => {
  const g = grammar({ a: str('if'), member: seq(str('.'), sym('a')) });
  assert.deepEqual(completionLines('', g), ['if', 'after\t.']);
  assert.deepEqual(completionLines('', g, { after: { '.': ['if'], '->': [] } }), [
    'if',
    'after\t.\tif',
    'after\t->',
  ]);
  assert.deepEqual(completionLines('', g, { after: {} }), ['if']);
  assert.throws(() => completionLines('', g, { after: { '.': ['else'] } }), /else is no word/);
  // The dot of a number is none, and without a word nothing follows it.
  const number = token(seq(pat('\\d+'), str('.'), pat('\\d+')));
  assert.deepEqual(completionLines('', grammar({ a: str('if'), number })), ['if']);
  assert.deepEqual(completionLines('', grammar({ dot: token(str('.')) })), []);
  const either = token(choice(str('.'), str('->')));
  assert.deepEqual(completionLines('', grammar({ a: str('if'), either })), ['if', 'after\t.']);
  const part = token(choice(seq(str('.'), pat('\\d+')), str('0')));
  assert.deepEqual(completionLines('', grammar({ a: str('if'), part })), ['if']);
  assert.deepEqual(completionLines('["if" "."] @keyword', null), ['if', 'after\t.']);
});

test('a word listed as unwanted is left out', () => {
  const g = grammar({ a: choice(str('doctype'), str('if')) });
  const given = { words: ['!doctype'], notWords: ['doctype'] };
  assert.deepEqual(completionLines('', g, given), ['!doctype', 'if']);
});

// A grammar update may give a listed word or drop an unwanted one, and the list in grammars.json has to follow.
test('every list of words in grammars.json is still needed', (t) => {
  let checked = 0;
  for (const entry of loadManifest().languages)
    for (const g of entry.grammars) {
      const checkout = path.join(cacheDir, 'git', `${entry.repo.replace('/', '__')}@${entry.rev}`);
      const file = path.join(checkout, g.src, 'grammar.json');
      if (!(g.words || g.notWords) || !existsSync(file)) continue;
      const query = path.join(languages, entry.id, 'queries', g.name, 'highlights.scm');
      const own = completionLines(
        readFileSync(query, 'utf8'),
        JSON.parse(readFileSync(file, 'utf8')),
      );
      for (const word of g.words ?? []) assert.ok(!own.includes(word), `${g.name} gives ${word}`);
      for (const word of g.notWords ?? []) assert.ok(own.includes(word), `${g.name} lacks ${word}`);
      checked++;
    }
  if (checked === 0) t.skip('no cached grammar with a list of words');
});

test('a reason stands next to every list in grammars.json', () => {
  for (const g of loadManifest().languages.flatMap((entry) => entry.grammars))
    for (const key of ['signs', 'words', 'notWords', 'notNames'] as const)
      assert.equal(g[key] != null, !!g[`${key}Reason`], `${g.name}: ${key}`);
});

test('without the grammar the words are the ones the query quotes', () => {
  const query = '["if" "=="] @keyword ((x) @type (#eq? @type "Self"))';
  assert.deepEqual(completionLines(query, null), ['if', 'names\tx']);
  assert.deepEqual(completionLines('', null), []);
});

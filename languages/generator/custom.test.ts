import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { CustomLanguageError, emitCustomLanguage, SHIPPED_IDS } from './custom.ts';
import { loadManifest, repoRoot } from './manifest.ts';
import { wasmImporting } from './wasm-fixture.ts';

const FIXTURE = path.join(repoRoot, 'tests/fixtures/kv_lite');
const CORE = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
  .version as string;

const temp = () => mkdtempSync(path.join(tmpdir(), 'codepad-custom-'));
const read = (dir: string, rel: string) => readFileSync(path.join(dir, rel), 'utf8');
const json = (dir: string, rel: string) => JSON.parse(read(dir, rel));

// A copy of the fixture a test may change.
function fixtureCopy(): string {
  const dir = path.join(temp(), 'kv_lite');
  cpSync(FIXTURE, dir, { recursive: true });
  return dir;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) walk(file, out);
    else out.push(file);
  }
  return out;
}

function rejects(fn: () => unknown, message: RegExp): void {
  assert.throws(fn, (e) => e instanceof CustomLanguageError && message.test(e.message));
}

test('emits a private package from the fixture', () => {
  const out = path.join(temp(), 'pkg');
  const r = emitCustomLanguage({ web: false, grammarDir: FIXTURE, outDir: out });
  assert.deepEqual(r, {
    id: 'kv_lite',
    npmName: 'codepad-lang-kv_lite',
    outDir: out,
    webSkipped: null,
    warnings: [],
  });
  const pkg = json(out, 'package.json');
  assert.equal(pkg.name, 'codepad-lang-kv_lite');
  assert.equal(pkg.private, true);
  assert.equal(pkg.license, 'UNLICENSED');
  assert.equal(pkg.version, '1.0.0');
  assert.deepEqual(pkg.peerDependencies, { 'react-native-codepad': `^${CORE}` });
  assert.deepEqual(pkg.codepad, { generated: true, core: CORE, symbol: 'kv_lite' });
  assert.equal(pkg.repository, undefined);
  assert.equal(pkg.author, undefined);
  assert.match(
    read(out, 'android/src/main/cpp/lang.c'),
    /Java_me_sectiontn_codepad_lang_kv_1lite_KvLiteLanguage_nativeLanguage/,
  );
  assert.ok(existsSync(path.join(out, 'ios/CPLangKvLite.swift')));
  assert.ok(existsSync(path.join(out, 'CodepadLangKvLite.podspec')));
  assert.ok(existsSync(path.join(out, 'grammar/src/parser.c')));
  assert.ok(existsSync(path.join(out, 'grammar/src/tree_sitter/parser.h')));
  assert.equal(existsSync(path.join(out, 'grammar/src/node-types.json')), false);
  assert.match(read(out, 'queries/kv_lite/highlights.scm'), /\(key\) @property/);
  assert.equal(existsSync(path.join(out, 'queries/kv_lite/injections.scm')), false);
  assert.equal(existsSync(path.join(out, 'THIRD_PARTY_NOTICES.md')), false);
  assert.match(read(out, 'README.md'), /npx react-native-codepad language/);
  assert.match(read(out, 'README.md'), /language="kv_lite"/);
  for (const file of walk(out)) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /SectionTN|nvim/, file);
  }
});

test('--id and --name rename the package, not the C entry point', () => {
  const out = path.join(temp(), 'pkg');
  const r = emitCustomLanguage({
    web: false,
    grammarDir: FIXTURE,
    outDir: out,
    id: 'kv',
    name: '@acme/kv',
  });
  assert.deepEqual(r, {
    id: 'kv',
    npmName: '@acme/kv',
    outDir: out,
    webSkipped: null,
    warnings: [],
  });
  assert.equal(json(out, 'package.json').name, '@acme/kv');
  assert.match(read(out, 'ios/CPLangKv.swift'), /tree_sitter_kv_lite\(\)/);
  assert.match(read(out, 'ios/CPLangKv.swift'), /public let id: String = "kv"/);
  assert.ok(existsSync(path.join(out, 'queries/kv/highlights.scm')));
});

test('relative paths resolve against cwd, and the default out is cwd/modules', () => {
  const cwd = temp();
  cpSync(FIXTURE, path.join(cwd, 'grammars/kv_lite'), { recursive: true });
  const r = emitCustomLanguage({ web: false, grammarDir: 'grammars/kv_lite', cwd });
  assert.equal(r.outDir, path.join(cwd, 'modules/codepad-lang-kv_lite'));
  assert.ok(existsSync(path.join(r.outDir, 'package.json')));
  const other = emitCustomLanguage({
    web: false,
    grammarDir: 'grammars/kv_lite',
    outDir: 'out/kv',
    cwd,
  });
  assert.equal(other.outDir, path.join(cwd, 'out/kv'));
});

test('an npm author object becomes one author string', () => {
  const dir = fixtureCopy();
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      version: '2.0.0',
      author: { name: 'Ann', email: 'a@b.c', url: 'https://x' },
    }),
  );
  const out = path.join(temp(), 'pkg');
  emitCustomLanguage({ web: false, grammarDir: dir, outDir: out });
  assert.equal(json(out, 'package.json').author, 'Ann <a@b.c> (https://x)');
  assert.equal(json(out, 'package.json').version, '2.0.0');
});

test('rejects ids that cannot name a package', () => {
  const out = path.join(temp(), 'pkg');
  rejects(
    () => emitCustomLanguage({ web: false, grammarDir: FIXTURE, outDir: out, id: 'Kv' }),
    /"Kv"/,
  );
  rejects(
    () => emitCustomLanguage({ web: false, grammarDir: FIXTURE, outDir: out, id: '1kv' }),
    /"1kv"/,
  );
  rejects(
    () => emitCustomLanguage({ web: false, grammarDir: FIXTURE, outDir: out, id: 'kv-lite' }),
    /"kv-lite"/,
  );
  rejects(
    () => emitCustomLanguage({ web: false, grammarDir: FIXTURE, outDir: out, id: 'fun' }),
    /Kotlin/,
  );
  rejects(
    () => emitCustomLanguage({ web: false, grammarDir: FIXTURE, outDir: out, id: 'int' }),
    /Java/,
  );
  rejects(
    () => emitCustomLanguage({ web: false, grammarDir: FIXTURE, outDir: out, id: 'python' }),
    /ships/,
  );
  rejects(
    () =>
      emitCustomLanguage({ web: false, grammarDir: FIXTURE, outDir: out, id: 'markdown_inline' }),
    /ships/,
  );
  assert.equal(existsSync(out), false);
});

test('rejects a grammar folder it cannot build', () => {
  const out = () => path.join(temp(), 'pkg');
  const broken = (change: (dir: string) => void): string => {
    const dir = fixtureCopy();
    change(dir);
    return dir;
  };
  const parser = (dir: string) => path.join(dir, 'src/parser.c');
  rejects(
    () => emitCustomLanguage({ web: false, grammarDir: path.join(temp(), 'empty'), outDir: out() }),
    /src\/parser\.c/,
  );
  const noSymbol = broken((d) =>
    writeFileSync(parser(d), read(d, 'src/parser.c').replace(/tree_sitter_kv_lite/g, 'kv')),
  );
  rejects(
    () => emitCustomLanguage({ web: false, grammarDir: noSymbol, outDir: out() }),
    /tree_sitter_/,
  );
  rejects(
    () => emitCustomLanguage({ web: false, grammarDir: withoutParserH(), outDir: out() }),
    /src\/tree_sitter\/parser\.h/,
  );
  const cxx = broken((d) => writeFileSync(path.join(d, 'src/scanner.cc'), ''));
  rejects(() => emitCustomLanguage({ web: false, grammarDir: cxx, outDir: out() }), /scanner\.cc/);
  const outside = broken((d) =>
    writeFileSync(path.join(d, 'src/scanner.c'), '#include"../common/scanner.h"\n'),
  );
  rejects(
    () => emitCustomLanguage({ web: false, grammarDir: outside, outDir: out() }),
    /\.\.\/common\/scanner\.h/,
  );
  const outsideHeader = broken((d) => {
    writeFileSync(path.join(d, 'src/scanner.c'), '#include "tag.h"\n');
    writeFileSync(path.join(d, 'src/tag.h'), '#include "../../common/tag.h"\n');
  });
  rejects(
    () => emitCustomLanguage({ web: false, grammarDir: outsideHeader, outDir: out() }),
    /src\/tag\.h includes "\.\.\/\.\.\/common\/tag\.h"/,
  );
  const oldAbi = broken((d) =>
    writeFileSync(
      parser(d),
      read(d, 'src/parser.c').replace(
        /#define LANGUAGE_VERSION \d+/,
        '#define LANGUAGE_VERSION 12',
      ),
    ),
  );
  rejects(() => emitCustomLanguage({ web: false, grammarDir: oldAbi, outDir: out() }), /ABI 12/);
  rejects(
    () => emitCustomLanguage({ web: false, grammarDir: withoutHighlights(), outDir: out() }),
    /queries\/highlights\.scm/,
  );
});

// The fixture without src/tree_sitter/parser.h.
function withoutParserH(): string {
  const dir = path.join(temp(), 'kv_lite');
  mkdirSync(dir, { recursive: true });
  cpSync(path.join(FIXTURE, 'queries'), path.join(dir, 'queries'), { recursive: true });
  mkdirSync(path.join(dir, 'src'));
  cpSync(path.join(FIXTURE, 'src/parser.c'), path.join(dir, 'src/parser.c'));
  return dir;
}

// The fixture without queries/highlights.scm.
function withoutHighlights(): string {
  const dir = path.join(temp(), 'kv_lite');
  mkdirSync(dir, { recursive: true });
  cpSync(path.join(FIXTURE, 'src'), path.join(dir, 'src'), { recursive: true });
  return dir;
}

test('stops on a pattern it would drop, and on inherits', () => {
  const dropped = fixtureCopy();
  writeFileSync(
    path.join(dropped, 'queries/highlights.scm'),
    '((key) @variable (#is-not? local))\n',
  );
  rejects(
    () => emitCustomLanguage({ web: false, grammarDir: dropped, outDir: path.join(temp(), 'pkg') }),
    /is-not\?/,
  );
  const inherits = fixtureCopy();
  writeFileSync(
    path.join(inherits, 'queries/highlights.scm'),
    '; inherits: ecma\n(key) @property\n',
  );
  rejects(
    () =>
      emitCustomLanguage({ web: false, grammarDir: inherits, outDir: path.join(temp(), 'pkg') }),
    /inherits/,
  );
});

test('carries the indents query and the trigger set its grammar gives', () => {
  const out = path.join(temp(), 'pkg');
  const r = emitCustomLanguage({ web: false, grammarDir: FIXTURE, outDir: out });
  assert.deepEqual(r.warnings, []);
  const kotlin = read(
    out,
    'android/src/main/java/me/sectiontn/codepad/lang/kv_lite/KvLiteLanguage.kt',
  );
  assert.match(kotlin, /override val indents: String\? = INDENTS/);
  assert.match(read(out, 'ios/CPLangKvLite.swift'), /public let indentTriggers: String = /);
  assert.match(read(out, 'queries/kv_lite/indents.scm'), /@indent\.begin/);
  assert.equal(read(out, 'queries/kv_lite/indent-triggers.txt'), 'end\nbegin\to\tend\n');
});

// The query names the rule only, so its closing keyword has to come from the grammar.
test('reads the closing keywords of a rule from src/grammar.json', () => {
  const dir = fixtureCopy();
  writeFileSync(path.join(dir, 'queries/indents.scm'), '(group) @indent.branch\n');
  const out = path.join(temp(), 'pkg');
  emitCustomLanguage({ web: false, grammarDir: dir, outDir: out });
  assert.match(read(out, 'queries/kv_lite/indent-triggers.txt'), /^end$/m);
});

// Folders that built before the command read indents.scm may hold one written for another editor.
test('builds without an indents query it cannot run, and says why', () => {
  const cases: [string, RegExp][] = [
    ['; inherits: ecma\n(group) @indent.begin\n', /queries\/indents\.scm uses "; inherits:"/],
    ['((group) @indent.begin (#not-same-line? @indent.begin "x"))\n', /not-same-line\?/],
  ];
  for (const [source, reason] of cases) {
    const dir = fixtureCopy();
    writeFileSync(path.join(dir, 'queries/indents.scm'), source);
    const out = path.join(temp(), 'pkg');
    const r = emitCustomLanguage({ web: false, grammarDir: dir, outDir: out });
    assert.equal(r.warnings.length, 1);
    assert.match(r.warnings[0] as string, reason);
    assert.equal(existsSync(path.join(out, 'queries/kv_lite/indents.scm')), false);
    assert.equal(existsSync(path.join(out, 'queries/kv_lite/indent-triggers.txt')), false);
  }
});

test('leaves out an indents query that names no capture the core reads', () => {
  for (const source of ['(_ "begin" "end" @end) @indent\n', '; nothing yet\n']) {
    const dir = fixtureCopy();
    writeFileSync(path.join(dir, 'queries/indents.scm'), source);
    const out = path.join(temp(), 'pkg');
    const r = emitCustomLanguage({ web: false, grammarDir: dir, outDir: out });
    assert.match(r.warnings[0] as string, /captures nothing as @indent\.begin/);
    assert.equal(existsSync(path.join(out, 'queries/kv_lite/indents.scm')), false);
  }
});

test('takes the words of a scanner from queries/indent-triggers.txt', () => {
  const dir = fixtureCopy();
  writeFileSync(path.join(dir, 'queries/indent-triggers.txt'), 'finsi\ti\n\nopen\toi\tfinsi\n');
  const out = path.join(temp(), 'pkg');
  emitCustomLanguage({ web: false, grammarDir: dir, outDir: out });
  assert.equal(
    read(out, 'queries/kv_lite/indent-triggers.txt'),
    'end\nbegin\to\tend\nfinsi\ti\nopen\toi\tfinsi\n',
  );
  writeFileSync(path.join(dir, 'queries/indent-triggers.txt'), 'finsi i\nopen\to\n');
  rejects(
    () => emitCustomLanguage({ web: false, grammarDir: dir, outDir: path.join(temp(), 'pkg') }),
    /indent-triggers\.txt: entry 2, "open\to"/,
  );
});

test('warns when no word that closes a block is known', () => {
  const dir = fixtureCopy();
  writeFileSync(path.join(dir, 'queries/indents.scm'), '(group) @indent.begin\n');
  writeFileSync(
    path.join(dir, 'src/grammar.json'),
    '{"rules": {"group": {"type": "SYMBOL", "name": "x"}}}',
  );
  const r = emitCustomLanguage({ web: false, grammarDir: dir, outDir: path.join(temp(), 'pkg') });
  assert.match(r.warnings[0] as string, /list them in queries\/indent-triggers\.txt/);
});

test('warns when src/grammar.json is not a grammar', () => {
  for (const text of ['{}', '{ "rules": ']) {
    const dir = fixtureCopy();
    writeFileSync(path.join(dir, 'src/grammar.json'), text);
    const r = emitCustomLanguage({ web: false, grammarDir: dir, outDir: path.join(temp(), 'pkg') });
    assert.deepEqual(r.warnings, [
      'src/grammar.json is not a tree-sitter grammar, trigger tokens come from the indents query only',
    ]);
  }
});

test('warns when the grammar has no src/grammar.json to read closing keywords from', () => {
  const bare = fixtureCopy();
  rmSync(path.join(bare, 'src/grammar.json'));
  const out = path.join(temp(), 'pkg');
  const r = emitCustomLanguage({ web: false, grammarDir: bare, outDir: out });
  assert.deepEqual(r.warnings, [
    'no src/grammar.json, trigger tokens come from the indents query only',
  ]);
  assert.equal(read(out, 'queries/kv_lite/indent-triggers.txt'), 'end\n');
});

// Builds the fixture with the given queries/completions.txt and returns the one of the package.
function completions(own?: string, change?: (dir: string) => void): string {
  const dir = fixtureCopy();
  if (own != null) writeFileSync(path.join(dir, 'queries/completions.txt'), own);
  change?.(dir);
  const out = path.join(temp(), 'pkg');
  emitCustomLanguage({ web: false, grammarDir: dir, outDir: out });
  return read(out, 'queries/kv_lite/completions.txt');
}

test('lists the words of the grammar for suggestions, with or without an indents query', () => {
  const expected = 'begin\nend\nfalse\ntrue\nnames\tkey\nsigns\t-\n';
  assert.equal(completions(), expected);
  assert.equal(
    completions(undefined, (dir) => rmSync(path.join(dir, 'queries/indents.scm'))),
    expected,
  );
});

test('without a grammar it can read the words are the ones the highlights query quotes', () => {
  const grammarJson = (dir: string) => path.join(dir, 'src/grammar.json');
  const expected = 'begin\nend\nnames\tkey\n';
  assert.equal(
    completions(undefined, (dir) => rmSync(grammarJson(dir))),
    expected,
  );
  const broken = '{"rules": {"group": {"type": "ALIAS", "named": true, "value": "key"}}}';
  assert.equal(
    completions(undefined, (dir) => writeFileSync(grammarJson(dir), broken)),
    expected,
  );
});

test('queries/completions.txt replaces only the parts it has', () => {
  assert.equal(
    completions('Schleife\r\n\r\nEnde\r\nSchleife\r\n'),
    'Ende\nSchleife\nnames\tkey\nsigns\t-\n',
  );
  assert.equal(
    completions('names\tkey\tstring\n'),
    'begin\nend\nfalse\ntrue\nnames\tkey\tstring\nsigns\t-\n',
  );
  assert.equal(completions('signs\t$\n'), 'begin\nend\nfalse\ntrue\nnames\tkey\nsigns\t$\n');
  assert.equal(
    completions('text\tstring\n'),
    'begin\nend\nfalse\ntrue\nnames\tkey\nsigns\t-\ntext\tstring\n',
  );
  // The words names and signs are fine on their own.
  assert.equal(completions('names\nsigns\n'), 'names\nsigns\nnames\tkey\nsigns\t-\n');
});

test('the signs of an author leave the generated words alone', () => {
  const dashed = (dir: string) => {
    const query = '\n((key) @function.builtin (#eq? @function.builtin "my-word"))\n';
    const file = path.join(dir, 'queries/highlights.scm');
    writeFileSync(file, readFileSync(file, 'utf8') + query);
  };
  const words = 'begin\nend\nfalse\nmy-word\ntrue\nnames\tkey\n';
  assert.equal(completions(undefined, dashed), `${words}signs\t-\n`);
  assert.equal(completions('signs\t\n', dashed), words);
  assert.equal(completions('signs\t$\n', dashed), `${words}signs\t$\n`);
});

test('no word follows the dot of a custom language unless its author lists some', () => {
  const dotted = (dir: string) => {
    const g = json(dir, 'src/grammar.json');
    g.rules.member = { type: 'SEQ', members: [{ type: 'STRING', value: '.' }, g.rules.key] };
    g.rules[Object.keys(g.rules)[0]!] = {
      type: 'CHOICE',
      members: [g.rules[Object.keys(g.rules)[0]!], { type: 'SYMBOL', name: 'member' }],
    };
    writeFileSync(path.join(dir, 'src/grammar.json'), JSON.stringify(g));
  };
  const rest = 'begin\nend\nfalse\ntrue\nnames\tkey\nsigns\t-\n';
  assert.equal(completions(undefined, dotted), `${rest}after\t.\n`);
  assert.equal(completions('Ende\n', dotted), 'Ende\nnames\tkey\nsigns\t-\nafter\t.\n');
  assert.equal(
    completions('after\t.\tend\nafter\t->\n', dotted),
    `${rest}after\t.\tend\nafter\t->\n`,
  );
  assert.equal(completions('after\t\n', dotted), rest);
  assert.throws(() => completions('after\t.\tendif\n', dotted), /after \. lists endif, /);
});

// With key read by the scanner, only the author can say that a word holds a dash.
test('the signs of an author bring the built-ins that need them', () => {
  const scanned = (dir: string) => {
    const file = path.join(dir, 'src/grammar.json');
    const { key: _, ...rules } = json(dir, 'src/grammar.json').rules;
    writeFileSync(file, JSON.stringify({ rules }));
    const query = '\n((key) @function.builtin (#eq? @function.builtin "my-word"))\n';
    const highlights = path.join(dir, 'queries/highlights.scm');
    writeFileSync(highlights, readFileSync(highlights, 'utf8') + query);
  };
  assert.equal(completions(undefined, scanned), 'begin\nend\nfalse\ntrue\nnames\tkey\n');
  assert.equal(
    completions('signs\t-\n', scanned),
    'begin\nend\nfalse\nmy-word\ntrue\nnames\tkey\nsigns\t-\n',
  );
});

test('names or signs with nothing after the tab means none', () => {
  assert.equal(completions('names\t\nsigns\t\n'), 'begin\nend\nfalse\ntrue\n');
});

test('a byte order mark is no part of the first line', () => {
  assert.equal(completions('\uFEFFnames\t\nEnde\n'), 'Ende\nsigns\t-\n');
});

test('stops on a line of queries/completions.txt it cannot read, with its number in the file', () => {
  const lines = [
    'end\ti',
    'names\tkey\t',
    'names\tkey ',
    'names\tkeys',
    'text\tkeys',
    'signs\t-\t$',
    'signs\t- ',
    'signs\tab',
    'after\t.\t',
    'after\t \tend',
  ];
  for (const line of lines) {
    const dir = fixtureCopy();
    writeFileSync(path.join(dir, 'queries/completions.txt'), `begin\n\n${line}\n`);
    const out = path.join(temp(), 'pkg');
    rejects(
      () => emitCustomLanguage({ web: false, grammarDir: dir, outDir: out }),
      /queries\/completions\.txt: line 3, /,
    );
    assert.equal(existsSync(out), false);
  }
});

test('a node type cannot be checked without src/grammar.json, only its spelling', () => {
  const bare = (dir: string) => rmSync(path.join(dir, 'src/grammar.json'));
  assert.equal(completions('names\tkeys\n', bare), 'begin\nend\nnames\tkeys\n');
  assert.throws(() => completions('names\tkey \n', bare), /line 1, /);
});

// Builds the fixture without its indents query and returns the warnings.
function warnings(grammarJson: string | null, own?: string): string[] {
  const dir = fixtureCopy();
  rmSync(path.join(dir, 'queries/indents.scm'));
  const file = path.join(dir, 'src/grammar.json');
  if (grammarJson == null) rmSync(file);
  else writeFileSync(file, grammarJson);
  if (own != null) writeFileSync(path.join(dir, 'queries/completions.txt'), own);
  return emitCustomLanguage({ web: false, grammarDir: dir, outDir: path.join(temp(), 'pkg') })
    .warnings;
}

test('says where the words to suggest come from when it cannot read a grammar', () => {
  const only = 'the words to suggest come from the highlights query only';
  assert.deepEqual(warnings(null), [`no src/grammar.json, ${only}`]);
  assert.deepEqual(warnings('{}'), [`src/grammar.json is not a tree-sitter grammar, ${only}`]);
  assert.deepEqual(warnings(null, 'Ende\n'), []);
  const broken = '{"rules": {"group": {"type": "ALIAS", "named": true, "value": "key"}}}';
  const [message, ...rest] = warnings(broken);
  assert.match(message ?? '', /^src\/grammar\.json is left out of the suggestions: .*undefined/);
  assert.deepEqual(rest, []);
});

test('refuses an output folder it did not generate', () => {
  const out = temp();
  writeFileSync(path.join(out, 'package.json'), JSON.stringify({ name: 'my-app' }));
  rejects(
    () => emitCustomLanguage({ web: false, grammarDir: FIXTURE, outDir: out }),
    /not generated/,
  );
  assert.equal(existsSync(path.join(out, 'android')), false);
});

test('regenerates its own output and removes stale files', () => {
  const out = path.join(temp(), 'pkg');
  emitCustomLanguage({ web: false, grammarDir: FIXTURE, outDir: out });
  const stale = path.join(out, 'queries/kv_lite/injections.scm');
  writeFileSync(stale, '');
  emitCustomLanguage({ web: false, grammarDir: FIXTURE, outDir: out });
  assert.equal(existsSync(stale), false);
  assert.ok(existsSync(path.join(out, 'queries/kv_lite/highlights.scm')));
});

test('SHIPPED_IDS matches grammars.json', () => {
  const ids = loadManifest().languages.flatMap((l) => [l.id, ...l.grammars.map((g) => g.name)]);
  assert.deepEqual([...SHIPPED_IDS].sort(), [...new Set(ids)].sort());
});

test('refuses a grammar whose C name is a grammar CodePad ships', () => {
  const dir = fixtureCopy();
  const parser = path.join(dir, 'src/parser.c');
  writeFileSync(
    parser,
    read(dir, 'src/parser.c').replace(/tree_sitter_kv_lite/g, 'tree_sitter_python'),
  );
  rejects(
    () =>
      emitCustomLanguage({
        web: false,
        grammarDir: dir,
        outDir: path.join(temp(), 'pkg'),
        id: 'python_ext',
      }),
    /tree_sitter_python.*grammar\.js/s,
  );
});

test('builds the web grammar when the core provides its imports', () => {
  const r = emitCustomLanguage({
    grammarDir: FIXTURE,
    outDir: path.join(temp(), 'pkg'),
    buildWasm: (_dir, out) => writeFileSync(out, wasmImporting(['malloc'])),
    allowedImports: ['malloc'],
  });
  assert.ok(existsSync(path.join(r.outDir, 'web/kv_lite.wasm')));
  assert.equal(r.webSkipped, null);
});

// Each web build problem leaves the native package written and the web folder out, with the reason.
function skipsWeb(opts: Partial<Parameters<typeof emitCustomLanguage>[0]>, reason: RegExp): void {
  const r = emitCustomLanguage({ grammarDir: FIXTURE, outDir: path.join(temp(), 'pkg'), ...opts });
  assert.ok(existsSync(path.join(r.outDir, 'package.json')));
  assert.ok(existsSync(path.join(r.outDir, 'grammar/src/parser.c')));
  assert.equal(existsSync(path.join(r.outDir, 'web')), false);
  assert.match(r.webSkipped ?? '', reason);
}

test('skips the web build naming an import the core lacks', () => {
  skipsWeb(
    {
      buildWasm: (_dir, out) => writeFileSync(out, wasmImporting(['malloc', 'qsort'])),
      allowedImports: ['malloc'],
    },
    /kv_lite\.wasm imports qsort, which the web core does not provide/,
  );
});

test('skips the web build when grammar.js is missing', () => {
  const dir = fixtureCopy();
  rmSync(path.join(dir, 'grammar.js'));
  skipsWeb({ grammarDir: dir, allowedImports: ['malloc'] }, /grammar\.js/);
});

test('skips the web build when the web core is not built', () => {
  const coreRoot = temp();
  const header = 'cpp/tree-sitter/lib/include/tree_sitter/api.h';
  cpSync(path.join(repoRoot, 'package.json'), path.join(coreRoot, 'package.json'));
  mkdirSync(path.dirname(path.join(coreRoot, header)), { recursive: true });
  cpSync(path.join(repoRoot, header), path.join(coreRoot, header));
  skipsWeb({ coreRoot, buildWasm: () => {} }, /lib\/web/);
});

test('skips the web build when the wasm build fails', () => {
  skipsWeb(
    {
      buildWasm: () => {
        throw new Error('network down');
      },
      allowedImports: ['malloc'],
    },
    /tree-sitter build --wasm failed/,
  );
});

test('a renamed id keeps the grammar entry point for the web loader', () => {
  const r = emitCustomLanguage({
    web: false,
    grammarDir: FIXTURE,
    outDir: path.join(temp(), 'pkg'),
    id: 'kv',
  });
  assert.equal(json(r.outDir, 'package.json').codepad.symbol, 'kv_lite');
});

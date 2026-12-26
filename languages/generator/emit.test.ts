import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  cmake,
  type EmitContext,
  type EmitEntry,
  emitPackage,
  type GrammarQueries,
  jniName,
  kotlinStringLiteral,
  type PackageIdentity,
  shippedIdentity,
  swiftRawString,
} from './emit.ts';

test('a grammar under another license joins MIT in the package license', () => {
  const entry = { id: 'ini', repo: 'r', rev: 'x', grammars: [{ name: 'ini', src: 'src' }] };
  const args = { version: '1.2.3', queries: {}, grammarLicense: null, nvimRev: 'n' };
  const license = (e: typeof entry & { license?: string }) =>
    shippedIdentity({ ...args, entry: e }).packageJson.license;
  assert.equal(license({ ...entry, license: 'Apache-2.0' }), 'MIT AND Apache-2.0');
  assert.equal(license(entry), 'MIT');
});

// npm packs only the files list plus package.json, README and LICENSE, so the query attribution needs an entry.
test('a shipped package publishes its third party notices', () => {
  const entry = { id: 'ini', repo: 'r', rev: 'x', grammars: [{ name: 'ini', src: 'src' }] };
  const identity = shippedIdentity({
    entry,
    version: '1.2.3',
    queries: {},
    grammarLicense: null,
    nvimRev: 'n',
  });
  assert.ok((identity.packageJson.files as string[]).includes('THIRD_PARTY_NOTICES.md'));
});

test('the notices name only the query files the package has', () => {
  const entry = { id: 'ini', repo: 'r', rev: 'x', grammars: [{ name: 'ini', src: 'src' }] };
  const of = (queries: Partial<GrammarQueries>) =>
    shippedIdentity({
      entry,
      version: '1.2.3',
      queries: {
        ini: { highlights: '(x) @x', injections: null, locals: null, indents: null, ...queries },
      },
      grammarLicense: null,
      nvimRev: 'n',
    }).notices ?? '';
  assert.match(of({}), /rewrote predicates in highlights\.scm\.\n/);
  assert.match(
    of({ indents: '(b) @indent.begin', locals: '(s) @local.scope' }),
    /rewrote predicates in highlights\.scm and indents\.scm\. locals\.scm is the upstream file\./,
  );
});

test('a grammar with indents embeds them and its trigger set, and writes the trigger file', () => {
  const entry = {
    id: 'pair',
    repo: 'r',
    rev: 'x',
    grammars: [
      { name: 'left', src: 'left/src' },
      { name: 'right', src: 'right/src' },
    ],
  };
  const base = { highlights: '(x) @x', injections: null, locals: null };
  const queries = {
    left: { ...base, indents: '(b) @indent.begin', indentTriggers: 'end\nelse' },
    right: { ...base, indents: null },
  };
  const outDir = mkdtempSync(path.join(tmpdir(), 'codepad-emit-'));
  const args = { entry, version: '1.2.3', queries, grammarLicense: null, nvimRev: 'n' };
  emitPackage({ ...args, outDir, grammarDir: outDir, identity: shippedIdentity(args) });
  const kotlin = (g: string, cls: string) =>
    readFileSync(
      path.join(outDir, `android/src/main/java/me/sectiontn/codepad/lang/${g}/${cls}.kt`),
      'utf8',
    );
  assert.match(kotlin('left', 'LeftLanguage'), /override val indents: String\? = INDENTS/);
  assert.match(kotlin('left', 'LeftLanguage'), /INDENT_TRIGGERS: String = """end\nelse"""/);
  assert.doesNotMatch(kotlin('right', 'RightLanguage'), /indents/);
  const swift = readFileSync(path.join(outDir, 'ios/CPLangLeft.swift'), 'utf8');
  assert.match(swift, /public let indents: String = /);
  assert.match(swift, /public let indentTriggers: String = /);
  assert.equal(
    readFileSync(path.join(outDir, 'queries/left/indent-triggers.txt'), 'utf8'),
    'end\nelse\n',
  );
  assert.ok(!existsSync(path.join(outDir, 'queries/right/indent-triggers.txt')));
});

test('a grammar with suggestion words embeds them with or without indents, and writes their file', () => {
  const words = 'if\nnames\tidentifier\nsigns\t$';
  const out = emitInto({ id: 'kv', grammars: [{ name: 'kv', src: 'src' }] }, IDENTITY, words);
  const kotlin = read(out, 'android/src/main/java/me/sectiontn/codepad/lang/kv/KvLanguage.kt');
  assert.match(kotlin, /override val completions: String\? = COMPLETIONS/);
  assert.ok(kotlin.includes(`COMPLETIONS: String = ${kotlinStringLiteral(words)}`));
  assert.doesNotMatch(kotlin, /indents/);
  const swift = read(out, 'ios/CPLangKv.swift');
  assert.ok(swift.includes(`public let completions: String = ${swiftRawString(words)}`));
  assert.equal(read(out, 'queries/kv/completions.txt'), `${words}\n`);
});

test('a grammar without suggestion words has no member and no file for them', () => {
  const out = emitInto({ id: 'kv', grammars: [{ name: 'kv', src: 'src' }] });
  const kotlin = read(out, 'android/src/main/java/me/sectiontn/codepad/lang/kv/KvLanguage.kt');
  assert.doesNotMatch(kotlin, /completions/i);
  assert.doesNotMatch(read(out, 'ios/CPLangKv.swift'), /completions/);
  assert.ok(!existsSync(path.join(out, 'queries/kv/completions.txt')));
});

// The browser loads each grammar from web/<grammar>.wasm, built before publishing.
test('shipped package files include web', () => {
  const entry = { id: 'ini', repo: 'r', rev: 'x', grammars: [{ name: 'ini', src: 'src' }] };
  const identity = shippedIdentity({
    entry,
    version: '1.2.3',
    queries: {},
    grammarLicense: null,
    nvimRev: 'n',
  });
  assert.ok((identity.packageJson.files as string[]).includes('web'));
});

test('jniName escapes underscores in package segments', () => {
  assert.equal(
    jniName(
      'me.sectiontn.codepad.lang.markdown_inline',
      'MarkdownInlineLanguage',
      'nativeLanguage',
    ),
    'Java_me_sectiontn_codepad_lang_markdown_1inline_MarkdownInlineLanguage_nativeLanguage',
  );
});

test('the string literal emitters escape their delimiters and chunk long text', () => {
  assert.equal(kotlinStringLiteral('a$b'), '"""a${\'$\'}b"""');
  assert.equal(kotlinStringLiteral('x"""y'), '"""x""${\'"\'}y"""');
  const long = 'q'.repeat(70_000);
  assert.match(
    kotlinStringLiteral(long),
    /^listOf\(\n\s+"""q+""",\n\s+"""q+""",\n\)\.joinToString\(""\)$/,
  );
  assert.equal(swiftRawString('a\\b"c'), '#"""\na\\b"c\n"""#');
  assert.equal(swiftRawString('x"""#y'), '##"""\nx"""#y\n"""##');
  assert.equal(swiftRawString('"^\\#(a)"'), '##"""\n"^\\#(a)"\n"""##');
});

test('cmake puts each grammar source dir on the include path', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'codepad-cmake-'));
  mkdirSync(path.join(dir, 'typescript/src'), { recursive: true });
  writeFileSync(path.join(dir, 'typescript/src/scanner.c'), '');
  const entry = {
    id: 'typescript',
    grammars: [{ name: 'typescript', src: 'typescript/src' }],
  };
  const text = cmake({ entry, grammarDir: dir } as EmitContext);
  assert.match(
    text,
    /target_include_directories\(codepad_lang_typescript PRIVATE \$\{GRAMMAR\}\/typescript\/src\)/,
  );
  assert.match(text, /\$\{GRAMMAR\}\/typescript\/src\/scanner\.c/);
});

const IDENTITY: PackageIdentity = {
  packageJson: { name: 'x' },
  readme: 'r',
  notices: null,
  podSource: '{ :git => "" }',
  podFallbacks: true,
};

// Emits into a temp folder from a grammar folder holding an empty src/parser.c; returns the out dir.
function emitInto(
  entry: EmitEntry,
  identity: PackageIdentity = IDENTITY,
  completions?: string,
): string {
  const root = mkdtempSync(path.join(tmpdir(), 'codepad-emit-'));
  const grammarDir = path.join(root, 'grammar');
  mkdirSync(path.join(grammarDir, 'src'), { recursive: true });
  writeFileSync(path.join(grammarDir, 'src/parser.c'), '');
  const outDir = path.join(root, 'out');
  const queries = Object.fromEntries(
    entry.grammars.map((g) => [
      g.name,
      { highlights: '(x) @y', injections: null, locals: null, indents: null, completions },
    ]),
  );
  emitPackage({ entry, version: '1.2.3', outDir, grammarDir, queries, identity });
  return outDir;
}

const read = (dir: string, rel: string) => readFileSync(path.join(dir, rel), 'utf8');

test('the Kotlin provider loads the library CMake builds', () => {
  const out = emitInto({ id: 'kv_lite', grammars: [{ name: 'kv_lite', src: 'src' }] });
  assert.match(read(out, 'android/CMakeLists.txt'), /add_library\(codepad_lang_kv_lite SHARED/);
  assert.match(
    read(out, 'android/src/main/java/me/sectiontn/codepad/lang/kv_lite/KvLiteLanguage.kt'),
    /System\.loadLibrary\("codepad_lang_kv_lite"\)/,
  );
});

test('a grammar symbol overrides the C entry point only', () => {
  const out = emitInto({ id: 'kv', grammars: [{ name: 'kv', src: 'src', symbol: 'kv_lite' }] });
  assert.match(
    read(out, 'android/src/main/cpp/lang.c'),
    /return \(jlong\) \(intptr_t\) tree_sitter_kv_lite\(\);/,
  );
  assert.match(read(out, 'ios/CPLangKv.h'), /const void \*tree_sitter_kv_lite\(void\);/);
  assert.match(read(out, 'ios/CPLangKv.swift'), /tree_sitter_kv_lite\(\)/);
  assert.match(read(out, 'ios/CPLangKv.swift'), /public let id: String = "kv"/);
});

test('the identity decides package.json, notices and the pod source', () => {
  const out = emitInto({ id: 'kv_lite', grammars: [{ name: 'kv_lite', src: 'src' }] });
  assert.deepEqual(JSON.parse(read(out, 'package.json')), { name: 'x' });
  assert.equal(read(out, 'README.md'), 'r\n');
  assert.equal(existsSync(path.join(out, 'THIRD_PARTY_NOTICES.md')), false);
  const podspec = read(out, 'CodepadLangKvLite.podspec');
  assert.match(podspec, /s\.source\s+= \{ :git => "" \}/);
  assert.match(podspec, /s\.authors\s+= package\["author"\] \|\| "unknown"/);
  assert.match(podspec, /s\.homepage\s+= package\["homepage"\] \|\| "https:\/\/reactnativecodepad/);
});

test('the shipped README links the docs site', () => {
  const entry = {
    id: 'kv_lite',
    repo: 'r',
    rev: 'v',
    grammars: [{ name: 'kv_lite', src: 'src' }],
  };
  const { readme } = shippedIdentity({
    entry,
    version: '1.2.3',
    queries: { kv_lite: { highlights: '(x) @y', injections: null, locals: null, indents: null } },
    grammarLicense: null,
    nvimRev: 'n',
  });
  assert.match(readme, /https:\/\/reactnativecodepad\.pages\.dev\/guides\/languages\//);
  assert.doesNotMatch(readme, /sectiontn\.github\.io/);
});

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureNames } from './captures.ts';
import { completionLines, nodeTypes } from './completions.ts';
import { emitPackage, type GrammarQueries } from './emit.ts';
import { pascal } from './entry.ts';
import { copyTree, parserAbi, readAbiRange } from './grammar-files.ts';
import { languageSymbol } from './host.ts';
import { parseInherits } from './queries.ts';
import { rewriteQuery } from './rewrite.ts';
import { type GrammarJson, indentTokens } from './triggers.ts';
import { grammarImportsOutside } from './wasm-imports.ts';

/** A grammar folder, an id or an output folder the command refuses, with the reason for the user. */
export class CustomLanguageError extends Error {}

/** Every id and grammar name in grammars.json: a custom package with one of them would clash with ours. */
export const SHIPPED_IDS: readonly string[] = [
  'c',
  'css',
  'dtd',
  'go',
  'html',
  'ini',
  'java',
  'javascript',
  'json',
  'kotlin',
  'markdown',
  'markdown_inline',
  'php',
  'php_only',
  'python',
  'rust',
  'sql',
  'swift',
  'tsx',
  'typescript',
  'xml',
  'yaml',
];

// The id is an Android package segment, and autolinking imports it from generated Java.
const RESERVED = new Set(
  [
    'as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while',
    'abstract assert boolean byte case catch char const default double enum extends final finally float goto implements import instanceof int long native new private protected public short static strictfp switch synchronized throws transient void volatile',
  ]
    .join(' ')
    .split(' '),
);
const INCLUDE = /^\s*#\s*include\s*"([^"]+)"/gm;
const ID = /^[a-z][a-z0-9_]*$/;
const GENERATED_DIRS = ['android', 'ios', 'queries', 'src', 'grammar', 'web'];
const GUIDE = 'https://reactnativecodepad.pages.dev/guides/custom-languages/';

// languages/generator in the repo and lib/cli in the package both sit two levels under the core root.
const defaultCoreRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export type CustomOptions = {
  grammarDir: string;
  outDir?: string;
  id?: string;
  name?: string;
  cwd?: string;
  coreRoot?: string;
  // Builds web/<id>.wasm for the browser, on by default.
  web?: boolean;
  buildWasm?: (grammarDir: string, out: string) => void;
  allowedImports?: readonly string[];
};

// webSkipped says why the web build was left out, null when it was built or not asked for.
export type CustomResult = {
  id: string;
  npmName: string;
  outDir: string;
  webSkipped: string | null;
  // What the package was built without, for the command to print.
  warnings: string[];
};

function fail(message: string): never {
  throw new CustomLanguageError(message);
}

function readIfExists(file: string): string | null {
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
}

function readJson(file: string): Record<string, unknown> | null {
  const text = readIfExists(file);
  if (text == null) return null;
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** npm allows an author object; the podspec reads one string. */
function authorString(author: unknown): string | undefined {
  if (typeof author === 'string') return author;
  if (author == null || typeof author !== 'object') return undefined;
  const { name, email, url } = author as { name?: string; email?: string; url?: string };
  if (!name) return undefined;
  return [name, email && `<${email}>`, url && `(${url})`].filter(Boolean).join(' ');
}

const INDENT_CAPTURE = /@indent\.(begin|end|branch|dedent|align|auto|ignore|zero)\b/;
const INDENT_TOKENS = 'indent-triggers.txt';

// The words an author lists for a grammar whose scanner reads them, one per line with tabs between its columns: a word
// that closes or continues a block, then "i" when it ignores case, or an opener's node type, "o" or "oi", and what
// closes it.
function ownTokens(text: string): string[] {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '');
  for (const [at, line] of lines.entries()) {
    const [word, flag, close, ...rest] = line.split('\t');
    const trigger = flag === undefined || (flag === 'i' && close === undefined);
    const pair = (flag === 'o' || flag === 'oi') && !!close;
    if (!word || rest.length > 0 || !(trigger || pair)) {
      fail(
        `queries/${INDENT_TOKENS}: entry ${at + 1}, "${line}", is neither a word, a word with "i", nor an opener, "o" and its closer, split by tabs.`,
      );
    }
  }
  return lines;
}

const COMPLETIONS = 'completions.txt';

// null is a part the file does not have.
type OwnCompletions = {
  words: string[] | null;
  names: string[] | null;
  signs: string | null;
  text: string[] | null;
  // A token and the words that can follow it.
  after: string[][] | null;
};

// An author's own file: a word per line, or a setting with its values behind it, split by tabs.
function ownCompletions(text: string, types: ReadonlySet<string> | null): OwnCompletions {
  const own: OwnCompletions = { words: null, names: null, signs: null, text: null, after: null };
  for (const [at, line] of text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .entries()) {
    const where = `queries/${COMPLETIONS}: line ${at + 1}, "${line}",`;
    const [first, ...rest] = line.split('\t');
    const none = rest.length === 1 && rest[0] === '';
    if (rest.length === 0) {
      if (line.trim() !== '') own.words = [...(own.words ?? []), line.trim()];
    } else if (
      (first === 'names' || first === 'text') &&
      (none || rest.every((type) => /^[\p{ID_Continue}$]+$/u.test(type)))
    ) {
      const unknown = none ? undefined : rest.find((type) => types && !types.has(type));
      if (unknown) fail(`${where} names ${unknown}, which src/grammar.json has no node for.`);
      own[first] = [...(own[first] ?? []), ...(none ? [] : rest)];
    } else if (
      first === 'signs' &&
      (none || (rest.length === 1 && /^[^\s\p{ID_Continue}]+$/u.test(rest[0]!)))
    )
      own.signs = (own.signs ?? '') + rest[0];
    else if (first === 'after' && (none || rest.every((part) => /^\S+$/u.test(part))))
      own.after = [...(own.after ?? []), ...(none ? [] : [rest])];
    else {
      fail(
        `${where} is neither a word, "names" or "text" and node types, "signs" and characters, nor "after", a token and words, split by tabs.`,
      );
    }
  }
  return own;
}

// The lines for the suggestions, with each part the author lists in place of the one the grammar gives.
function completionsOf(
  highlights: string,
  grammar: GrammarJson | null,
  own: OwnCompletions,
): string[] {
  const lines = completionLines(highlights, grammar, { words: own.words ?? [] });
  // The signs an author gives can make a built-in a word, and never take one away.
  const more = own.signs ? completionLines(highlights, grammar, { signs: own.signs }) : [];
  const found = (name: string) => lines.filter((line) => line.startsWith(`${name}\t`));
  const words = own.words
    ? [...new Set(own.words)].sort()
    : [...new Set([...lines, ...more])].filter((line) => !line.includes('\t')).sort();
  const names = own.names?.length ? [['names', ...own.names].join('\t')] : [];
  const signs = own.signs ? [`signs\t${own.signs}`] : [];
  for (const [token, ...allowed] of own.after ?? []) {
    const unknown = allowed.find((word) => !words.includes(word));
    if (unknown)
      fail(
        `queries/${COMPLETIONS}: after ${token} lists ${unknown}, which is no word of the language.`,
      );
  }
  return [
    ...words,
    ...(own.names ? names : found('names')),
    ...(own.signs == null ? found('signs') : signs),
    ...(own.text?.length ? [['text', ...own.text].join('\t')] : []),
    ...(own.after?.map((line) => ['after', ...line].join('\t')) ?? found('after')),
  ];
}

function customQuery(file: string, rel: string, injections: boolean): string {
  const src = readFileSync(file, 'utf8');
  if (parseInherits(src).parents.length > 0) {
    fail(
      `${rel} uses "; inherits:", which a local grammar cannot resolve. Copy the parent query into it.`,
    );
  }
  let result: ReturnType<typeof rewriteQuery>;
  try {
    result = rewriteQuery(src, { injections });
  } catch (e) {
    fail(`${rel}: ${(e as Error).message}`);
  }
  if (result.dropped.length > 0) {
    const lines = result.dropped.map((d) => `  ${d.pattern.text.split('\n')[0]}: ${d.reason}`);
    fail(`${rel} has patterns react-native-codepad cannot run:\n${lines.join('\n')}`);
  }
  return result.text;
}

/** The first quoted include under src that resolves outside it, since the package copies src only. */
function outsideInclude(src: string, dir = src): { file: string; include: string } | null {
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) {
      const found = outsideInclude(src, file);
      if (found) return found;
      continue;
    }
    if (!/\.(c|h|inc)$/.test(name)) continue;
    for (const [, include] of readFileSync(file, 'utf8').matchAll(INCLUDE)) {
      const target = path.relative(src, path.resolve(dir, include!));
      if (target === '..' || target.startsWith(`..${path.sep}`) || path.isAbsolute(target)) {
        return { file: path.relative(src, file), include: include! };
      }
    }
  }
  return null;
}

/** Clears what an earlier run wrote, and refuses a folder this command did not write. */
function prepareOut(outDir: string): void {
  if (!existsSync(outDir) || readdirSync(outDir).length === 0) return;
  const pkg = readJson(path.join(outDir, 'package.json'));
  const codepad = pkg?.codepad as { generated?: unknown } | undefined;
  if (codepad?.generated !== true) {
    fail(`${outDir} exists and was not generated by this command. Choose another --out.`);
  }
  for (const name of GENERATED_DIRS)
    rmSync(path.join(outDir, name), { recursive: true, force: true });
  for (const name of readdirSync(outDir)) {
    if (name.endsWith('.podspec')) rmSync(path.join(outDir, name));
  }
}

function readme(npmName: string, id: string, highlights: string): string {
  const keys = captureNames(highlights).map((n) => `- \`${n}\``);
  return `# ${npmName}

Generated by \`npx react-native-codepad language\`. Do not edit it by hand: change the grammar or its queries and run the command again.

Pass \`language="${id}"\` to \`CodeEditor\`. Theme token keys this package produces:

${keys.join('\n')}

See the [custom languages guide](${GUIDE}).
`;
}

/** Builds a language package for react-native-codepad from a tree-sitter grammar folder. */
export function emitCustomLanguage(opts: CustomOptions): CustomResult {
  const cwd = opts.cwd ?? process.cwd();
  const coreRoot = opts.coreRoot ?? defaultCoreRoot;
  const core = String(readJson(path.join(coreRoot, 'package.json'))?.version);
  const grammarDir = path.resolve(cwd, opts.grammarDir);
  const src = path.join(grammarDir, 'src');

  const parserC = path.join(src, 'parser.c');
  if (!existsSync(parserC)) {
    fail(`${parserC} not found. Run tree-sitter generate in the grammar folder first.`);
  }
  const symbol = languageSymbol(readFileSync(parserC, 'utf8'));
  if (!symbol)
    fail('src/parser.c has no tree_sitter_<name> function. Is it tree-sitter generate output?');
  // iOS links every language pod statically, so two grammars with one C name share a parser.
  if (SHIPPED_IDS.includes(symbol)) {
    fail(
      `src/parser.c defines tree_sitter_${symbol}, the same function as a language react-native-codepad ships. Rename the grammar in grammar.js and run tree-sitter generate again.`,
    );
  }
  if (!existsSync(path.join(src, 'tree_sitter/parser.h'))) {
    fail(
      'src/tree_sitter/parser.h not found. Keep the tree_sitter folder that tree-sitter generate writes.',
    );
  }
  if (existsSync(path.join(src, 'scanner.cc'))) {
    fail('src/scanner.cc is C++. Only a C scanner, src/scanner.c, is supported.');
  }
  const outside = outsideInclude(src);
  if (outside) {
    fail(
      `src/${outside.file} includes "${outside.include}" from outside src/. Move that file into src/.`,
    );
  }
  const abi = readAbiRange(path.join(coreRoot, 'cpp/tree-sitter/lib/include/tree_sitter/api.h'));
  const version = parserAbi(parserC);
  if (version < abi.min || version > abi.max) {
    fail(
      `src/parser.c has ABI ${version}, and react-native-codepad ${core} loads ABI ${abi.min} to ${abi.max}. Regenerate it with tree-sitter 0.26.`,
    );
  }

  const id = opts.id ?? symbol;
  if (!ID.test(id)) {
    fail(
      `id "${id}" must start with a lowercase letter and hold only lowercase letters, digits and underscores.`,
    );
  }
  if (RESERVED.has(id))
    fail(`id "${id}" is a Kotlin or Java keyword and cannot name the Android package.`);
  if (SHIPPED_IDS.includes(id))
    fail(`id "${id}" is a language react-native-codepad ships. Pass another --id.`);

  const highlightsFile = path.join(grammarDir, 'queries/highlights.scm');
  if (!existsSync(highlightsFile)) fail('queries/highlights.scm not found.');
  const web = opts.web ?? true;
  let webSkipped: string | null = null;
  if (web && !opts.buildWasm && !existsSync(path.join(grammarDir, 'grammar.js'))) {
    webSkipped = 'grammar.js is not next to src/, and the web build needs it.';
  }
  const allowed = web && !webSkipped ? (opts.allowedImports ?? coreImports(coreRoot)) : null;
  if (web && !webSkipped && !allowed) {
    webSkipped = 'react-native-codepad has no web core build (lib/web).';
  }
  const injectionsFile = path.join(grammarDir, 'queries/injections.scm');
  const indentsFile = path.join(grammarDir, 'queries/indents.scm');
  const queries: GrammarQueries = {
    highlights: customQuery(highlightsFile, 'queries/highlights.scm', false),
    injections: existsSync(injectionsFile)
      ? customQuery(injectionsFile, 'queries/injections.scm', true)
      : null,
    locals: null,
    indents: null,
  };
  const warnings: string[] = [];
  if (existsSync(indentsFile)) {
    // Another editor's query may be there, and the language works without it.
    let why: string | null = null;
    try {
      const query = customQuery(indentsFile, 'queries/indents.scm', false);
      if (INDENT_CAPTURE.test(query)) queries.indents = query;
      else
        why =
          'queries/indents.scm captures nothing as @indent.begin, @indent.branch or @indent.end.';
    } catch (e) {
      if (!(e instanceof CustomLanguageError)) throw e;
      why = e.message;
    }
    if (why) warnings.push(`${why}\nThe package is built without indentation rules.`);
  }
  const grammarFile = path.join(src, 'grammar.json');
  const json = readJson(grammarFile);
  const grammarJson = json?.rules ? (json as unknown as GrammarJson) : null;
  const noGrammar = existsSync(grammarFile)
    ? 'src/grammar.json is not a tree-sitter grammar'
    : 'no src/grammar.json';
  if (queries.indents != null) {
    if (!grammarJson) {
      warnings.push(`${noGrammar}, trigger tokens come from the indents query only`);
    }
    let tokens: string[];
    try {
      tokens = indentTokens(queries.indents, grammarJson);
    } catch {
      // A grammar.json no tree-sitter wrote, or one nested past the stack.
      tokens = indentTokens(queries.indents, null);
      warnings.push(
        'src/grammar.json cannot be read, trigger tokens come from the indents query only',
      );
    }
    const listed = readIfExists(path.join(grammarDir, 'queries', INDENT_TOKENS));
    if (listed != null) tokens = [...new Set([...tokens, ...ownTokens(listed)])];
    else if (tokens.length === 0) {
      warnings.push(
        `no word that closes or continues a block found in src/grammar.json. When a scanner reads them, list them in queries/${INDENT_TOKENS}.`,
      );
    }
    queries.indentTriggers = tokens.join('\n');
  }
  const listed = readIfExists(path.join(grammarDir, 'queries', COMPLETIONS)) ?? '';
  const suggest = (grammar: GrammarJson | null): string[] => {
    const own = ownCompletions(listed, grammar && nodeTypes(grammar));
    if (!grammarJson && queries.indents == null && !own.words) {
      warnings.push(`${noGrammar}, the words to suggest come from the highlights query only`);
    }
    return completionsOf(queries.highlights ?? '', grammar, own);
  };
  let completions: string[];
  try {
    completions = suggest(grammarJson);
  } catch (e) {
    if (e instanceof CustomLanguageError) throw e;
    completions = suggest(null);
    warnings.push(`src/grammar.json is left out of the suggestions: ${(e as Error).message}`);
  }
  if (completions.length > 0) queries.completions = completions.join('\n');

  const npmName = opts.name ?? `codepad-lang-${id}`;
  const outDir = path.resolve(cwd, opts.outDir ?? path.join('modules', `codepad-lang-${id}`));
  prepareOut(outDir);
  copyTree(src, path.join(outDir, 'grammar/src'));

  const grammarPkg = readJson(path.join(grammarDir, 'package.json')) ?? {};
  const author = authorString(grammarPkg.author);
  const packageJson: Record<string, unknown> = {
    name: npmName,
    version: typeof grammarPkg.version === 'string' ? grammarPkg.version : '0.0.0',
    description: `tree-sitter ${pascal(id)} grammar for react-native-codepad`,
    private: true,
    license: 'UNLICENSED',
    ...(author ? { author } : {}),
    main: './src/index.ts',
    types: './src/index.ts',
    files: [
      'src',
      'android',
      'ios',
      'grammar',
      'queries',
      'web',
      '*.podspec',
      '!android/build',
      '!android/.cxx',
    ],
    keywords: ['react-native', 'codepad', 'tree-sitter', id],
    peerDependencies: { 'react-native-codepad': `^${core}` },
    // The C entry point stays tree_sitter_<symbol> when --id renames the package.
    codepad: { generated: true, core, symbol },
  };
  emitPackage({
    entry: { id, grammars: [{ name: id, src: 'src', symbol }] },
    version: core,
    outDir,
    grammarDir: path.join(outDir, 'grammar'),
    queries: { [id]: queries },
    identity: {
      packageJson,
      readme: readme(npmName, id, queries.highlights ?? ''),
      notices: null,
      podSource: '{ :git => "" }',
      podFallbacks: true,
    },
  });
  if (allowed && !webSkipped) {
    webSkipped = buildWeb(grammarDir, outDir, id, allowed, opts.buildWasm ?? treeSitterWasm);
  }
  return { id, npmName, outDir, webSkipped, warnings };
}

// The C functions the web core exports to grammars, written by cpp/web/build.sh.
function coreImports(coreRoot: string): string[] | null {
  const list = readJson(path.join(coreRoot, 'lib/web/grammar-imports.json'));
  return Array.isArray(list) ? (list as string[]) : null;
}

// tree-sitter's own CLI builds the grammar with a compiler it downloads, so no Emscripten is needed here.
function treeSitterWasm(grammarDir: string, out: string): void {
  execFileSync('npx', ['--yes', 'tree-sitter-cli@0.26', 'build', '--wasm', '-o', out, grammarDir], {
    stdio: 'inherit',
  });
}

// Builds web/<id>.wasm and returns null, or removes the web folder and returns why it could not.
function buildWeb(
  grammarDir: string,
  outDir: string,
  id: string,
  allowed: readonly string[],
  build: (grammarDir: string, out: string) => void,
): string | null {
  const dir = path.join(outDir, 'web');
  const out = path.join(dir, `${id}.wasm`);
  mkdirSync(dir, { recursive: true });
  let extra: string[];
  try {
    build(grammarDir, out);
    extra = grammarImportsOutside(readFileSync(out), allowed);
  } catch {
    rmSync(dir, { recursive: true, force: true });
    return 'tree-sitter build --wasm failed.';
  }
  if (extra.length === 0) return null;
  rmSync(dir, { recursive: true, force: true });
  return `${id}.wasm imports ${extra.join(', ')}, which the web core does not provide.`;
}

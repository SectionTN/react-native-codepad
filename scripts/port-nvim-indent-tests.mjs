// Ports nvim-treesitter's indent tests at the pinned revision into tests/indent: the fixture files unchanged,
// and one JSON per spec that the indent fixture runners read. Needs gh (signed in) and lua.
// Usage: node scripts/port-nvim-indent-tests.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = 'nvim-treesitter/nvim-treesitter';
const REF = 'e289100ff98969e118c702199d88b764ce9e7fdf';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'tests/indent');
// Spec name to the grammar that parses its files. Specs for grammars we do not ship are left out.
const SPECS = {
  c: 'c',
  css: 'css',
  go: 'go',
  html: 'html',
  java: 'java',
  javascript: 'javascript',
  jsx: 'javascript',
  php: 'php',
  python: 'python',
  rust: 'rust',
  sql: 'sql',
  swift: 'swift',
  yaml: 'yaml',
};

function api(endpoint) {
  return JSON.parse(
    execFileSync('gh', ['api', `repos/${REPO}/contents/${endpoint}?ref=${REF}`], {
      encoding: 'utf8',
      maxBuffer: 1 << 26,
    }),
  );
}

function file(repoPath) {
  return Buffer.from(api(repoPath).content, 'base64');
}

// Every file under a repo folder, recursively, as repo paths.
function list(dir) {
  const files = [];
  for (const entry of api(dir)) {
    if (entry.type === 'dir') files.push(...list(entry.path));
    else if (entry.type === 'file') files.push(entry.path);
  }
  return files;
}

const normal = (p) => path.posix.normalize(p).replace(/\/$/, '');
const scratch = mkdtempSync(path.join(tmpdir(), 'nvim-indent-'));
mkdirSync(out, { recursive: true });
writeFileSync(path.join(out, 'LICENSE'), file('LICENSE'));
for (const [spec, grammar] of Object.entries(SPECS)) {
  rmSync(path.join(out, spec), { recursive: true, force: true });
  const specFile = path.join(scratch, `${spec}_spec.lua`);
  writeFileSync(specFile, file(`tests/indent/${spec}_spec.lua`));
  const cases = JSON.parse(
    execFileSync('lua', [path.join(root, 'scripts/port-nvim-indent-tests.lua'), specFile], {
      encoding: 'utf8',
    }),
  );
  const base = cases.base_dir;
  const dirs = new Set();
  for (const w of cases.whole_file) for (const d of w.dirs) dirs.add(normal(d));
  for (const n of cases.new_line) dirs.add(normal(path.posix.dirname(n.file)));
  const files = new Set();
  for (const d of dirs) for (const f of list(normal(path.posix.join(base, d)))) files.add(f);
  for (const f of files) {
    const target = path.join(out, spec, path.posix.relative(base, f));
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, file(f));
  }
  const rel = (f) => path.posix.relative(base, f);
  const failures = new Set(
    cases.whole_file.flatMap((w) => w.expected_failures.map((f) => normal(f))),
  );
  const wholeFile = [];
  for (const w of cases.whole_file) {
    for (const d of w.dirs) {
      const under = normal(path.posix.join(base, d));
      for (const f of [...files].filter((x) => x.startsWith(`${under}/`)).sort()) {
        wholeFile.push({ file: rel(f), xfail: failures.has(normal(rel(f))) });
      }
    }
  }
  const json = {
    grammar,
    source: `nvim-treesitter tests/indent at ${REF}, Apache-2.0`,
    tabSize: cases.buf_opts.shiftwidth,
    insertSpaces: cases.buf_opts.expandtab !== false,
    wholeFile,
    newLine: cases.new_line.map((n) => ({
      file: normal(n.file),
      line: n.on_line,
      text: n.text,
      indent: n.indent,
      xfail: n.xfail,
    })),
  };
  writeFileSync(path.join(out, `${spec}.json`), `${JSON.stringify(json, null, 2)}\n`);
  process.stdout.write(
    `${spec}: ${wholeFile.length} whole files, ${json.newLine.length} new lines\n`,
  );
}
rmSync(scratch, { recursive: true, force: true });

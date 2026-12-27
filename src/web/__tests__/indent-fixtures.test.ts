import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@jest/globals';
import {
  builtCore,
  cstring,
  loadCore,
  loadGrammar,
  pumpAll,
  type RawCore,
  ROOT,
  utf16,
  webGrammars,
} from '../../../tests/web/core';

type Spec = {
  grammar: string;
  tabSize: number;
  insertSpaces: boolean;
  wholeFile: { file: string; xfail: boolean }[];
};

const fixtures = join(ROOT, 'tests/indent');
const dir = builtCore('build/web-test', 'cpp/web/build.sh --test');
const grammars = webGrammars();
const specs = readdirSync(fixtures)
  .filter((f) => f.endsWith('.json'))
  .map((f) => ({
    name: f.slice(0, -5),
    spec: JSON.parse(readFileSync(join(fixtures, f), 'utf8')) as Spec,
  }));
const missing = specs.filter(({ spec }) => !grammars.some((w) => w.grammar === spec.grammar));
if (dir && missing.length > 0)
  console.warn(`grammars not built (${missing.map((s) => s.name)}), run yarn build:web-grammars`);

function columns(line: string, tab: number): number {
  let n = 0;
  for (const c of line) {
    if (c === ' ') n++;
    else if (c === '\t') n += tab - (n % tab);
    else break;
  }
  return n;
}

// The lines whose computed indent is not the one they have. -1 keeps the line.
function wrongLines(m: RawCore, text: string, spec: Spec): string[] {
  const e = utf16(m, text, (p, n) => m._cpw_open(p, n, 8000n));
  const settings = m._malloc(16);
  m.HEAP32.set([spec.tabSize, spec.insertSpaces ? 1 : 0, 1, 1], settings >> 2);
  m._cp_editor_set_settings(m._cpw_editor(e), settings);
  m._free(settings);
  cstring(m, spec.grammar, (id) => m._cpw_set_language(e, id));
  pumpAll(m);
  const wrong: string[] = [];
  text.split('\n').forEach((line, i) => {
    if (line.trim() === '') return;
    const own = columns(line, spec.tabSize);
    const computed = m._cpw_test_indent_line(e, i);
    if (computed !== own && computed !== -1) wrong.push(`${i + 1}: ${computed}, expected ${own}`);
  });
  m._cpw_close(e);
  return wrong;
}

(dir && missing.length === 0 ? test : test.skip)(
  "every line of nvim-treesitter's indent fixtures computes its own indent",
  async () => {
    const m = await loadCore(dir as string);
    for (const g of grammars) loadGrammar(m, g.wasm, g.grammar, g.queries);
    for (const { name, spec } of specs) {
      for (const { file, xfail: listed } of spec.wholeFile) {
        // Neovim moves the lines of a macro to column 0, which the editor leaves alone.
        const xfail = listed && file !== 'preproc_func.c';
        const text = readFileSync(join(fixtures, name, file), 'utf8');
        const wrong = wrongLines(m, text, spec);
        // nvim lists the files it gets wrong, so one that passes here is a change too.
        expect({ name, file, wrong: xfail ? wrong.length > 0 : wrong }).toEqual({
          name,
          file,
          wrong: xfail ? true : [],
        });
      }
    }
    pumpAll(m);
  },
  // Every fixture in one test, which takes over a second on an idle machine.
  60_000,
);

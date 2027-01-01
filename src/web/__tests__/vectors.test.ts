import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import {
  builtCore,
  loadCore,
  loadGrammar,
  pumpAll,
  ROOT,
  webGrammars,
} from '../../../tests/web/core';
import type { CompletionKind, Decoration } from '../../types';
import {
  type CompletionBox,
  CompletionFlags,
  type CompletionKey,
  type CompletionKeyResult,
  type CompletionRequest,
  type CompletionRow,
  type CompletionSide,
  type CompletionState,
  fitCompletionBox,
} from '../core/Completions';
import {
  type ChangeOrigin,
  EditorCore,
  type MoveUnit,
  SearchError,
  type WebChange,
} from '../core/EditorCore';
import { type Anchor, Layout } from '../core/Layout';
import type { CoreModule } from '../core/module';
import { countLabel, kindLabel, labelParts, scrollToRow } from '../suggestionStyle';

type Json = Record<string, unknown>;

// CP_COMPLETION_TEXT.
const COMPLETION_TEXT = 10;

const dir = builtCore('build/web-test', 'cpp/web/build.sh --test');
const files = readdirSync(join(ROOT, 'tests/vectors'))
  .filter((f) => f.endsWith('.json'))
  .sort();
const grammars = webGrammars();
let m: CoreModule;

beforeAll(async () => {
  if (dir) m = await loadCore(dir);
  // For the language op.
  if (dir) for (const g of grammars) loadGrammar(m, g.wasm, g.grammar, g.queries);
});

afterAll(() => {
  if (dir) pumpAll(m);
});

// Line for line port of tests/swift/VectorRunner.swift: the same ops, the same expect keys, the same messages.
class VectorRunner {
  // The module takes a clock below zero for no clock, so this one has room to be set back.
  private clock = 1_000_000;
  private readonly core: EditorCore;
  private changes: WebChange[] = [];
  private lastResult: unknown = null;
  private lastError: string | null = null;
  private layoutView: Layout | null = null;
  private anchor: Anchor | null = null;
  private widthChanged = false;
  // The flags the ops keep, the last state, the request the last op made and every id asked for so far.
  private completionFlags = 0;
  private completionState: CompletionState | null = null;
  private asked: CompletionRequest | null = null;
  private askedDelay = 0;
  private askedIds: number[] = [];
  private keyResult: CompletionKeyResult | null = null;
  // The id of the row the press op put a finger on, and the version of the list before the op.
  private pressedId = -1;
  private versionBefore = 0;
  private snippetBefore = 0;
  // The next popup op starts from its side and width, as a view does while its list is open.
  private box: CompletionBox | null = null;

  constructor(private readonly testCase: Json) {
    this.core = new EditorCore(m, (testCase.text as string | undefined) ?? '');
    this.core.setClock(this.clock);
  }

  private layout(op: Json): void {
    let vp = this.layoutView;
    if (!vp) {
      vp = new Layout(this.core);
      vp.attach();
      this.layoutView = vp;
    }
    const before = vp.textAreaWidth;
    const insets = (op.insets as number[] | undefined) ?? [0, 0, 0, 0];
    vp.rowHeight = int(op, 'rowHeight');
    vp.gutterWidth = int(op, 'gutter');
    vp.textPadding = int(op, 'padding');
    vp.wrap = bool(op, 'wrap', false);
    vp.resize(int(op, 'width'), int(op, 'height'));
    vp.setInsets(
      insets[0] as number,
      insets[1] as number,
      insets[2] as number,
      insets[3] as number,
    );
    this.widthChanged = vp.textAreaWidth !== before;
  }

  run(): void {
    const ops = (this.testCase.ops as Json[] | undefined) ?? [];
    ops.forEach((op, i) => {
      this.lastResult = null;
      this.lastError = null;
      this.asked = null;
      this.keyResult = null;
      this.versionBefore = this.completionState?.version ?? 0;
      this.snippetBefore = this.core.snippets.state.version;
      this.apply(op);
      this.changes.push(...this.core.takeChanges());
      if (op.expect) this.check(op.expect as Json, `after op ${i + 1} (${string(op, 'op')})`);
    });
    if (this.testCase.expect) this.check(this.testCase.expect as Json, 'at end');
  }

  close(): void {
    this.core.close();
  }

  private apply(op: Json): void {
    const core = this.core;
    const name = string(op, 'op');
    const vp = this.layoutView;
    switch (name) {
      case 'replace':
        core.replace(
          int(op, 'start'),
          int(op, 'end'),
          string(op, 'text'),
          (op.origin as ChangeOrigin | undefined) ?? 'api',
        );
        break;
      case 'setSelection':
        core.setSelection(int(op, 'anchor'), int(op, 'head'));
        break;
      case 'selectAll':
        core.selectAll();
        break;
      case 'move':
        core.move(string(op, 'unit') as MoveUnit, int(op, 'dir') > 0, bool(op, 'extend', false));
        break;
      case 'selectWord':
        core.selectWordAt(int(op, 'offset'));
        break;
      case 'type':
        core.typeText(string(op, 'text'));
        break;
      case 'insertText':
        core.insertText(repeated(op));
        break;
      case 'setText':
        core.setText(string(op, 'text'), bool(op, 'keepHistory', false));
        break;
      case 'backspace':
        core.backspace();
        break;
      case 'delete':
        core.delete();
        break;
      case 'undo':
        this.lastResult = core.undo();
        break;
      case 'redo':
        this.lastResult = core.redo();
        break;
      case 'enter':
        core.insertNewline();
        break;
      case 'language':
        if (!core.setLanguage(string(op, 'grammar'))) throw new Error('the language is not loaded');
        pumpAll(m);
        break;
      case 'settle':
        pumpAll(m);
        break;
      // One call per character, as a keyboard sends them.
      case 'keys':
        for (const c of string(op, 'text')) core.typeText(c);
        break;
      case 'indentCap':
        m._cpw_test_set_indent_cap(int(op, 'micros'));
        break;
      case 'indentParses':
        this.lastResult = core.indentStats().parses;
        break;
      case 'tab':
        core.tab();
        break;
      case 'shiftTab':
        core.shiftTab();
        break;
      case 'indent':
        core.indent();
        break;
      case 'outdent':
        core.outdent();
        break;
      case 'bracketMatch':
        this.lastResult = core.bracketMatch(0);
        break;
      case 'search':
        try {
          core.setSearch({
            text: string(op, 'text'),
            regex: bool(op, 'regex', false),
            caseSensitive: bool(op, 'caseSensitive', false),
            wholeWord: bool(op, 'wholeWord', false),
          });
          core.ensureMatches();
          this.lastResult = core.matchCount;
        } catch (error) {
          this.lastError = error instanceof SearchError ? error.message : 'invalid';
        }
        break;
      case 'findNext':
        this.lastResult = core.findNext();
        break;
      case 'findPrevious':
        this.lastResult = core.findPrevious();
        break;
      case 'replaceCurrent':
        this.lastResult = core.replaceCurrent(string(op, 'text'));
        break;
      case 'replaceAll':
        this.lastResult = core.replaceAll(repeated(op));
        break;
      case 'clearSearch':
        core.clearSearch();
        break;
      case 'config': {
        const s = core.settings;
        core.settings = {
          tabSize: (op.tabSize as number | undefined) ?? s.tabSize,
          insertSpaces: (op.insertSpaces as boolean | undefined) ?? s.insertSpaces,
          autoIndent: (op.autoIndent as boolean | undefined) ?? s.autoIndent,
          autoCloseBrackets: (op.autoCloseBrackets as boolean | undefined) ?? s.autoCloseBrackets,
        };
        break;
      }
      case 'offsetToPosition':
        this.lastResult = core.offsetToPosition(int(op, 'offset'));
        break;
      case 'positionToOffset':
        this.lastResult = core.positionToOffset(int(op, 'line'), int(op, 'column'));
        break;
      case 'getLine':
        this.lastResult = core.line(int(op, 'index'));
        break;
      case 'wait':
        this.clock += int(op, 'ms');
        core.setClock(this.clock);
        break;
      case 'decorate':
        core.setDecorations(
          ((op.items as Json[] | undefined) ?? []).map(decorationOf),
          (op.revision as number | undefined) ?? -1,
        );
        break;
      case 'layout':
        this.layout(op);
        break;
      case 'measure': {
        if (!vp) throw new Error('measure before layout');
        for (const [line, rows, width] of measuredLines(op)) vp.measured(line, rows, width);
        break;
      }
      case 'draw': {
        if (!vp) throw new Error('draw before layout');
        vp.beginDraw(vp.scrollX, vp.scrollY);
        this.lastResult = vp.measure(
          measuredLines(op).flat(),
          vp.firstVisibleLine(),
          vp.lastVisibleLine(),
        );
        vp.endDraw();
        break;
      }
      case 'scrollTo':
        if (vp) this.lastResult = vp.scrollTo(int(op, 'x'), int(op, 'y'));
        break;
      case 'scrollBy':
        if (vp)
          this.lastResult = vp.scrollTo(vp.scrollX + int(op, 'dx'), vp.scrollY + int(op, 'dy'));
        break;
      case 'reveal':
        if (vp) {
          this.lastResult = vp.reveal(
            int(op, 'left'),
            int(op, 'top'),
            int(op, 'right'),
            int(op, 'bottom'),
          );
        }
        break;
      case 'popup':
        this.box = popup(op, bool(op, 'opens', false) ? null : this.box);
        break;
      case 'countLabel': {
        const { template, own } = op as { template?: string; own?: string };
        const n = int(op, 'n');
        const text = (of: number) => String(template).replaceAll('#', String(of));
        const counts =
          template === undefined ? [] : Array.from({ length: 100 }, (_, i) => text(i + 1));
        if (own !== undefined) counts[Math.min(n, 100) - 1] = own;
        this.lastResult = countLabel(
          { loading: '', empty: '', counts, kinds: [], next: '', done: '' },
          n,
        );
        break;
      }
      case 'kindLabel': {
        const { kinds, kind } = op as { kinds: string[]; kind: CompletionKind };
        this.lastResult = kindLabel(
          { loading: '', empty: '', counts: [], kinds, next: '', done: '' },
          kind,
        );
        break;
      }
      case 'labelRuns': {
        const parts = labelParts(string(op, 'label'), op.matched as number[]);
        this.lastResult = parts.map((p) => (p.matched ? `[${p.text}]` : p.text)).join('');
        break;
      }
      case 'scrollToRow':
        this.lastResult = scrollToRow(
          int(op, 'at'),
          int(op, 'row'),
          int(op, 'from'),
          int(op, 'rows'),
          int(op, 'rowHeight'),
          int(op, 'height'),
        );
        break;
      case 'pageReveal': {
        const [rowTop, rowBottom] = op.row as number[];
        const [visibleTop, visibleBottom] = op.visible as number[];
        const [rangeUp, rangeDown] = op.range as number[];
        this.lastResult = m._cp_page_reveal_delta(
          rowTop as number,
          rowBottom as number,
          visibleTop as number,
          visibleBottom as number,
          int(op, 'keyboardTop'),
          int(op, 'offset'),
          rangeUp as number,
          rangeDown as number,
        );
        break;
      }
      case 'anchor':
        this.anchor = vp?.anchor() ?? null;
        break;
      case 'restore':
        if (this.anchor) vp?.restore(this.anchor);
        break;
      case 'resetRows':
        vp?.resetRows();
        break;
      case 'completions':
        core.completions.configure({
          enabled: bool(op, 'enabled', true),
          builtIn: bool(op, 'builtIn', false),
          provider: bool(op, 'provider', false),
          triggerCharacters: (op.signs as string | undefined) ?? '',
          minLength: (op.minLength as number | undefined) ?? 2,
        });
        this.syncCompletions();
        break;
      case 'typed':
        for (const c of string(op, 'text')) {
          core.typeText(c);
          this.syncCompletions(CompletionFlags.Typed);
        }
        break;
      case 'compose':
        this.compose(
          int(op, 'start'),
          int(op, 'end'),
          string(op, 'text'),
          bool(op, 'whole', false),
        );
        this.syncCompletions(CompletionFlags.Typed);
        break;
      case 'sync': {
        this.keepCompletionFlags(op);
        let flags = bool(op, 'typed', false) ? CompletionFlags.Typed : 0;
        if (bool(op, 'suspended', false)) flags |= CompletionFlags.Suspended;
        this.syncCompletions(flags);
        break;
      }
      case 'show':
        this.took(core.completions.show(core.snapshot, this.completionFlags));
        break;
      case 'hide':
        core.completions.hide();
        this.syncCompletions();
        break;
      case 'select':
        core.completions.select(int(op, 'row'));
        this.syncCompletions();
        break;
      case 'key':
        this.keyResult = core.completions.key(
          string(op, 'key') as CompletionKey,
          bool(op, 'onScreen', false) ? CompletionFlags.OnScreen : 0,
        );
        this.syncCompletions();
        break;
      // A finger goes down on a row. An accept with pressed is the same finger going up.
      case 'press':
        this.pressedId = this.rowId(int(op, 'row'));
        break;
      case 'accept': {
        const id = op.row === undefined ? -1 : this.rowId(int(op, 'row'));
        this.lastResult = core.completions.accept(bool(op, 'pressed', false) ? this.pressedId : id);
        // The views accept as input.
        this.syncCompletions(CompletionFlags.Typed);
        break;
      }
      case 'answer': {
        const { items, text } = packAnswer((op.items as Json[] | undefined) ?? []);
        const id = this.askedIds.at((op.request as number | undefined) ?? -1) ?? 0;
        this.lastResult = core.completions.answer(id, items, text, bool(op, 'incomplete', false));
        this.syncCompletions();
        break;
      }
      // Opens the list by hand and takes the one row of the answer.
      case 'snippet': {
        core.completions.configure({
          enabled: true,
          builtIn: false,
          provider: true,
          triggerCharacters: '',
          minLength: 2,
        });
        this.took(core.completions.show(core.snapshot, this.completionFlags));
        const filter = this.asked?.word ?? '';
        const item = { label: 'x', insert: string(op, 'text'), filter, snippet: true };
        const { items, text } = packAnswer([item]);
        const answered = core.completions.answer(this.askedIds.at(-1) ?? 0, items, text, false);
        expectEqual('somebody waits for the snippet', answered, true);
        this.lastResult = core.completions.accept();
        this.syncCompletions(CompletionFlags.Typed);
        break;
      }
      case 'next':
        this.lastResult = core.snippets.move(true);
        break;
      case 'previous':
        this.lastResult = core.snippets.move(false);
        break;
      case 'endSnippet':
        core.snippets.end();
        break;
      default:
        throw new Error(`op not implemented: ${name}`);
    }
  }

  private rowId(row: number): number {
    const [found] = this.core.completions.rows(row, 1);
    if (!found) throw new Error(`no row ${row}`);
    return found.id;
  }

  // The on-screen keyboard and the strip stay as the last sync op set them.
  private keepCompletionFlags(op: Json): void {
    this.completionFlags = bool(op, 'onScreen', false) ? CompletionFlags.OnScreen : 0;
    if (bool(op, 'strip', false)) this.completionFlags |= CompletionFlags.Strip;
  }

  private syncCompletions(flags = 0): void {
    this.took(this.core.completions.sync(this.core.snapshot, this.completionFlags | flags));
  }

  // A request is made as soon as the state names it, with no delay.
  private took(state: CompletionState): void {
    this.completionState = state;
    if (state.request === 0 || state.request === this.askedIds.at(-1)) return;
    this.askedIds.push(state.request);
    this.asked = this.core.completions.request(state.request);
    this.askedDelay = state.requestDelay;
  }

  // What the keyboard sessions send for a composed word: only the part that differs, or the whole word as from Safari.
  private compose(start: number, end: number, text: string, whole: boolean): void {
    const old = this.core.text(start, end);
    const shorter = whole ? 0 : Math.min(old.length, text.length);
    let head = 0;
    while (head < shorter && old[head] === text[head]) head++;
    let tail = 0;
    while (tail < shorter - head && old.at(-1 - tail) === text.at(-1 - tail)) tail++;
    if (old !== text) {
      this.core.inputReplace(start + head, end - tail, text.slice(head, text.length - tail));
    }
    this.core.setSelection(start + text.length, start + text.length);
  }

  private check(expect: Json, at: string): void {
    const core = this.core;
    const same = (key: string, actual: unknown, expected: unknown) =>
      expectEqual(`${key} ${at}`, actual, expected);
    if (expect.decorations) {
      same(
        'decorations',
        core.decorations().map(describeDecoration),
        (expect.decorations as Json[]).map((d) => describeDecoration(decorationOf(d))),
      );
    }
    if (expect.gapRows) {
      const expected: Record<string, number> = {};
      for (const [k, v] of Object.entries(expect.gapRows as Json)) expected[k] = v as number;
      same('gapRows', Object.fromEntries(core.gapRows()), expected);
    }
    if (expect.box) {
      const box = this.box as CompletionBox;
      const place = [box.x, box.y, box.width, box.height];
      const wanted = expect.box as number[];
      if (!isNear(place, wanted)) same('box', place, wanted);
      same('side', box.side, sideOf(string(expect, 'side')));
      same('shown', box.rows, expect.shown);
    }
    if (typeof expect.text === 'string') same('text', core.text(), expect.text);
    if (typeof expect.length === 'number') same('length', core.length, expect.length);
    if (typeof expect.lineCount === 'number') same('lineCount', core.lineCount, expect.lineCount);
    if (typeof expect.revision === 'number') same('revision', core.revision, expect.revision);
    if (expect.selection) {
      const s = expect.selection as Json;
      same('selection', core.selection, { anchor: int(s, 'anchor'), head: int(s, 'head') });
    }
    if (expect.position) {
      const p = expect.position as Json;
      same('position', this.lastResult, { line: int(p, 'line'), column: int(p, 'column') });
    }
    if (typeof expect.canUndo === 'boolean') same('canUndo', core.canUndo, expect.canUndo);
    if (typeof expect.canRedo === 'boolean') same('canRedo', core.canRedo, expect.canRedo);
    if (typeof expect.offset === 'number') same('offset', this.lastResult, expect.offset);
    if (typeof expect.line === 'string') same('line', this.lastResult, expect.line);
    if (expect.matches) same('matches', core.matches, (expect.matches as number[][]).flat());
    if ('found' in expect) {
      const f = expect.found as Json | null;
      same('found', this.lastResult, f ? { index: int(f, 'index'), total: int(f, 'total') } : null);
    }
    if ('result' in expect) this.checkResult(expect.result, at);
    if (typeof expect.limited === 'boolean') same('limited', core.matchLimited, expect.limited);
    if ('brackets' in expect) same('brackets', this.lastResult, expect.brackets);
    if (expect.changes) {
      const list = expect.changes as Json[];
      same('change count', this.changes.length, list.length);
      list.forEach((e, i) => {
        const c = this.changes[i];
        if (!c) return;
        same(`change ${i} start`, c.start, int(e, 'start'));
        same(`change ${i} end`, c.start + c.removedLength, int(e, 'end'));
        same(`change ${i} text`, c.inserted, string(e, 'text'));
        same(`change ${i} origin`, c.origin, string(e, 'origin'));
      });
    }
    if (typeof expect.error === 'boolean') {
      same(
        expect.error ? 'error expected' : 'no error expected',
        this.lastError !== null,
        expect.error,
      );
    }
    this.checkSnippet(expect, at);
    this.checkLayout(expect, at);
    this.checkCompletions(expect, at);
  }

  // stop is the current one or null, stops the ranges and flags of all: c for current, = for its copies, 0 for the last.
  private checkSnippet(expect: Json, at: string): void {
    const state = this.core.snippets.state;
    const same = (key: string, actual: unknown, expected: unknown) =>
      expectEqual(`${key} ${at}`, actual, expected);
    if ('stop' in expect)
      same('stop', state.active ? [state.range.start, state.range.end] : null, expect.stop);
    if (typeof expect.hasPrevious === 'boolean')
      same('hasPrevious', state.hasPrevious, expect.hasPrevious);
    if (typeof expect.nextIsLast === 'boolean')
      same('nextIsLast', state.nextIsLast, expect.nextIsLast);
    if (expect.stops) {
      const stops = this.core.snippets.stops.map(
        (s) =>
          `${s.range.start} ${s.range.end}${s.current ? ' c' : ''}${s.copy ? ' =' : ''}${s.last ? ' 0' : ''}`,
      );
      same('stops', stops, expect.stops);
    }
    if (typeof expect.snippetMoved === 'boolean')
      same('snippetMoved', state.version !== this.snippetBefore, expect.snippetMoved);
  }

  private checkCompletions(expect: Json, at: string): void {
    if (!this.completionState) return;
    // Ops that are not about the list, such as undo, leave the state to this sync.
    this.syncCompletions();
    const state = this.completionState;
    const rows = this.core.completions.rows(0, state.count);
    const pluck = (key: keyof CompletionRow) => rows.map((r) => r[key]);
    const same = (key: string, actual: unknown, expected: unknown) =>
      expectEqual(`${key} ${at}`, actual, expected);
    if ('list' in expect) same('list', state.open ? pluck('label') : null, expect.list);
    if (typeof expect.selected === 'number') same('selected', state.selected, expect.selected);
    if (typeof expect.loading === 'boolean') same('loading', state.loading, expect.loading);
    if (expect.range) same('range', [state.start, state.end], expect.range);
    if (typeof expect.byHand === 'boolean') same('byHand', state.byHand, expect.byHand);
    if (typeof expect.strip === 'boolean') same('strip', state.strip, expect.strip);
    if (expect.details) same('details', pluck('detail'), expect.details);
    if (expect.sources) same('sources', pluck('source'), expect.sources);
    if (expect.kinds) same('kinds', pluck('kind'), expect.kinds);
    if (expect.matched) same('matched', rows[0]?.matched, expect.matched);
    if (expect.indexes) same('indexes', pluck('index'), expect.indexes);
    if (typeof expect.moved === 'boolean') {
      same('moved', state.version !== this.versionBefore, expect.moved);
    }
    if (typeof expect.key === 'string') same('key', this.keyResult, expect.key);
    if ('asked' in expect) {
      const e = expect.asked as Json | null;
      const asked = this.asked;
      same('asked word', asked?.word, e?.word);
      same('asked start', asked?.range.start, e?.start);
      same('asked end', asked?.range.end, e?.end);
      same('asked reason', asked?.reason, e?.reason);
      if (e?.inside !== undefined) same('asked inside', asked?.inside, e.inside);
      if (e?.delay !== undefined) same('asked delay', this.askedDelay, e.delay);
      if (e?.line !== undefined) same('asked line', asked?.position.line, e.line);
      if (e?.column !== undefined) same('asked column', asked?.position.column, e.column);
      if (e?.revision !== undefined) same('asked revision', asked?.revision, e.revision);
      if (e?.language !== undefined) same('asked language', asked?.languageId, e.language);
    }
  }

  private checkLayout(expect: Json, at: string): void {
    const vp = this.layoutView;
    if (!vp) return;
    const same = (key: string, actual: unknown, expected: unknown) =>
      expectEqual(`${key} ${at}`, actual, expected);
    // Read first, since asking for the gaps outside a draw must leave the scroll read after it alone.
    if (expect.gaps) {
      same(
        'gaps',
        vp.gaps().map((g) => [g.line, g.top, g.rows]),
        expect.gaps,
      );
    }
    if (typeof expect.widthChanged === 'boolean')
      same('widthChanged', this.widthChanged, expect.widthChanged);
    if (expect.scroll) same('scroll', [vp.scrollX, vp.scrollY], expect.scroll);
    if (expect.maxScroll) same('maxScroll', [vp.maxScrollX, vp.maxScrollY], expect.maxScroll);
    if (expect.content) same('content', [vp.contentWidth, vp.contentHeight], expect.content);
    if (expect.visible)
      same('visible', [vp.firstVisibleLine(), vp.lastVisibleLine()], expect.visible);
    if (typeof expect.totalRows === 'number') same('totalRows', vp.totalRows, expect.totalRows);
    for (const [k, v] of Object.entries((expect.rowStart as Json | undefined) ?? {})) {
      same(`rowStart ${k}`, vp.rowStart(Number(k)), v);
    }
    for (const [k, v] of Object.entries((expect.lineAtRow as Json | undefined) ?? {})) {
      same(`lineAtRow ${k}`, vp.lineAtRow(Number(k)), v);
    }
    for (const [k, v] of Object.entries((expect.isGapRow as Json | undefined) ?? {})) {
      same(`isGapRow ${k}`, vp.isGapRow(Number(k)), v);
    }
    for (const [k, v] of Object.entries((expect.lineTop as Json | undefined) ?? {})) {
      same(`lineTop ${k}`, vp.lineTop(Number(k)), v);
    }
  }

  private checkResult(expected: unknown, at: string): void {
    if (['boolean', 'number', 'string'].includes(typeof expected)) {
      expectEqual(`result ${at}`, this.lastResult, expected);
    } else {
      throw new Error(`result ${at}: unsupported expectation ${String(expected)}`);
    }
  }
}

function expectEqual(what: string, actual: unknown, expected: unknown): void {
  expect({ what, value: actual }).toEqual({ what, value: expected });
}

function sideOf(name: string): CompletionSide {
  if (name === 'none') return 'unplaced';
  if (name === 'below' || name === 'above') return name;
  throw new Error(`unknown side ${name}`);
}

function popup(op: Json, last: CompletionBox | null): CompletionBox {
  const [lineTop, lineBottom] = op.line as [number, number];
  const [left, top, right, bottom] = op.free as [number, number, number, number];
  return fitCompletionBox(m, {
    wordX: int(op, 'word'),
    lineTop,
    lineBottom,
    left,
    top,
    right,
    bottom,
    rowHeight: int(op, 'row'),
    rows: int(op, 'rows'),
    width: int(op, 'width'),
    labelInset: int(op, 'inset'),
    side: op.side ? sideOf(string(op, 'side')) : last?.side,
    lastWidth: last?.width,
  });
}

// The buffer cp_completion_answer reads.
function packAnswer(list: Json[]): { items: number[]; text: string } {
  const items: number[] = [];
  let text = '';
  const add = (value: unknown): number => {
    if (typeof value !== 'string') return -1;
    text += value;
    return value.length;
  };
  for (const o of list) {
    for (const key of ['label', 'insert', 'detail', 'filter', 'sort']) items.push(add(o[key]));
    const [start, end] = (o.range as [number, number] | undefined) ?? [-1, -1];
    const extra = (o.extra as [number, number, string][] | undefined) ?? [];
    const kind = (o.kind as number | undefined) ?? COMPLETION_TEXT;
    items.push(kind, o.snippet === true ? 1 : 0, start, end, extra.length);
    for (const e of extra) items.push(e[0], e[1], add(e[2]));
  }
  return { items, text };
}

function decorationOf(o: Json): Decoration {
  switch (string(o, 'kind')) {
    case 'underline':
      return {
        kind: 'underline',
        range: { start: int(o, 'start'), end: int(o, 'end') },
        color: '#000000',
        thickness: (o.thickness as number | undefined) ?? 1,
      };
    case 'gap':
      return { kind: 'gap', line: int(o, 'line'), rows: int(o, 'rows') };
    case 'lineBackground':
      return { kind: 'lineBackground', line: int(o, 'line'), color: '#000000' };
    default:
      throw new Error(`unknown decoration kind ${string(o, 'kind')}`);
  }
}

// Only what mapping changes: kind and range, or kind, line and rows.
function describeDecoration(d: Decoration): string {
  switch (d.kind) {
    case 'underline':
      return `underline ${d.range.start} ${d.range.end}`;
    case 'gap':
      return `gap ${d.line} ${d.rows}`;
    case 'lineBackground':
      return `lineBackground ${d.line}`;
  }
}

// (line, rows) or (line, rows, width) per measured line, with -1 for no width.
function measuredLines(op: Json): [number, number, number][] {
  return ((op.lines as number[][] | undefined) ?? []).map(([line, rows, width = -1]) => [
    line as number,
    rows as number,
    width,
  ]);
}

function int(o: Json, key: string): number {
  const v = o[key];
  if (typeof v !== 'number') throw new Error(`missing int ${key}`);
  return v;
}

function string(o: Json, key: string): string {
  const v = o[key];
  if (typeof v !== 'string') throw new Error(`missing string ${key}`);
  return v;
}

// The op's text, times over for one too long to write out.
function repeated(op: Json): string {
  return string(op, 'text').repeat((op.times as number | undefined) ?? 1);
}

function bool(o: Json, key: string, fallback: boolean): boolean {
  const v = o[key];
  return typeof v === 'boolean' ? v : fallback;
}

for (const file of files) {
  const { cases } = JSON.parse(readFileSync(join(ROOT, 'tests/vectors', file), 'utf8')) as {
    cases: Json[];
  };
  describe(file, () => {
    for (const c of cases) {
      const name = c.name as string;
      // A pending case pins behavior the engine does not have yet.
      const pending = typeof c.pending === 'string' && c.pending.length > 0;
      const grammar = (c.ops as Json[]).find((op) => op.op === 'language')?.grammar;
      const built = grammar === undefined || grammars.some((g) => g.grammar === grammar);
      (dir && built && !pending ? test : test.skip)(name, () => {
        const runner = new VectorRunner(c);
        // No limit, so a busy machine gives the same answers.
        m._cpw_test_set_indent_cap(0);
        try {
          runner.run();
        } finally {
          runner.close();
          m._cpw_test_set_indent_cap(-(2 ** 31));
        }
      });
    }
  });
}

const javascript = join(ROOT, 'languages/javascript/web/javascript.wasm');
if (dir && !existsSync(javascript))
  console.warn('javascript grammar not built, run yarn build:web-grammars');

(dir && existsSync(javascript) ? test : test.skip)(
  'closing an editor mid-parse leaves no live snapshot',
  () => {
    pumpAll(m);
    const slots = m._cpw_test_slots();
    loadGrammar(m, javascript, 'javascript', join(ROOT, 'languages/javascript/queries/javascript'));
    const js10k = readFileSync(join(ROOT, 'tests/highlight/javascript.txt'), 'utf8').repeat(15);
    const core = new EditorCore(m, 'let a = 1;\n', 1000);
    expect(core.setLanguage('javascript')).toBe(true);
    pumpAll(m);
    expect(core.snapshot).not.toBe(0);
    core.setText(js10k);
    m._cpw_pump(1, 0);
    expect(m._cpw_pump(0, 0)).toBeGreaterThan(0);
    core.close();
    pumpAll(m);
    expect(m._cpw_test_held_snapshots()).toBe(0);
    expect(m._cpw_test_slots()).toBe(slots);
  },
);

// Reading the names of a long file takes many turns, and its colors would wait for all of them.
(dir && existsSync(javascript) ? test : test.skip)(
  'a snapshot lands before the names of the file are read',
  () => {
    pumpAll(m);
    loadGrammar(m, javascript, 'javascript', join(ROOT, 'languages/javascript/queries/javascript'));
    const core = new EditorCore(m, 'const value = other;\n'.repeat(5000), 1000);
    core.completions.configure({
      enabled: true,
      builtIn: true,
      provider: false,
      triggerCharacters: '',
      minLength: 2,
    });
    core.setLanguage('javascript');
    core.completions.sync(0, 0);
    let left = 1;
    while (core.snapshot === 0 && left > 0) left = m._cpw_pump(0, 0);
    expect(core.snapshot).not.toBe(0);
    expect(left).toBeGreaterThan(0);
    core.close();
    pumpAll(m);
  },
);

// A provider can reply once its editor is gone, and by then another one may have its memory.
(dir ? test : test.skip)('an answer after close reaches no editor', () => {
  const open = () => {
    const core = new EditorCore(m);
    core.completions.configure({
      enabled: true,
      builtIn: false,
      provider: true,
      triggerCharacters: '',
      minLength: 2,
    });
    core.typeText('co');
    return { core, request: core.completions.sync(0, CompletionFlags.Typed).request };
  };
  const { items, text } = packAnswer([{ label: 'console' }]);
  const gone = open();
  gone.core.close();
  const next = open();
  expect(gone.core.completions.answer(gone.request, items, text, false)).toBe(false);
  expect(next.core.completions.sync(0, 0).loading).toBe(true);
  next.core.close();
});

function isNear(place: number[], wanted: number[]): boolean {
  // Asked this way, since NaN is neither more nor less than anything.
  return place.every((v, i) => Math.abs(v - (wanted[i] as number)) <= 1e-5);
}

test('a vector takes no place that is not a number', () => {
  expect(isNear([86, 124.000001], [86, 124])).toBe(true);
  for (const wrong of [Number.NaN, Number.POSITIVE_INFINITY, 87])
    expect(isNear([wrong, 124], [86, 124])).toBe(false);
});

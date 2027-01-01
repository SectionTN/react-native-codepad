import type {
  CompletionDisplay,
  CompletionLabels,
  StyledCompletionOptions,
} from './completionStyle';
import type {
  NativeCompletionLabels,
  NativeCompletionOptions,
  NativeCompletionRequest,
  NativeCompletionRow,
  NativeCompletions,
  NativeSnippet,
} from './specs/CodeEditorView.nitro';
import type {
  Completion,
  CompletionAnswer,
  CompletionKind,
  CompletionProvider,
  CompletionsEvent,
  Range,
  SnippetEvent,
} from './types';

const MAX_ITEMS = 20_000;
// The most rows an app gets, so a long list costs a key no more than a short one.
export const SENT_ROWS = 100;
const INT32_MAX = 2_147_483_647;
const DEFAULT_MIN_LENGTH = 2;
// The most letters the core waits for.
const MAX_MIN_LENGTH = 20;
const DISPLAYS: readonly unknown[] = ['auto', 'popup', 'strip', 'none'];
// Until the editor draws a list, one that says nothing is for the app to draw.
const DEFAULT_DISPLAY = 'none';
// The values of display with which the editor draws the list itself, by platform.
const DRAWN: Record<'web' | 'android' | 'ios', readonly CompletionDisplay[]> = {
  web: ['auto', 'popup', 'strip'],
  android: ['auto', 'popup', 'strip'],
  ios: ['auto', 'popup', 'strip'],
};
// The most suggestions with a text of their own.
export const COUNTED = 100;
const NO_LABELS: NativeCompletionLabels = {
  loading: '',
  empty: '',
  counts: [],
  kinds: [],
  next: '',
  done: '',
};
// A list on its way from native can still show an answer that newer ones replaced.
const KEPT_ANSWERS = 3;

// In the order of the CP_COMPLETION kinds of codepad.h.
export const COMPLETION_KINDS: readonly CompletionKind[] = [
  'function',
  'method',
  'variable',
  'constant',
  'property',
  'class',
  'type',
  'module',
  'keyword',
  'snippet',
  'text',
];
const TEXT_KIND = COMPLETION_KINDS.indexOf('text');

export type PackedAnswer = {
  // What cp_completion_answer reads.
  items: Int32Array;
  text: string;
  incomplete: boolean;
  // The app's own objects, at the index the core gives their rows.
  kept: Completion[];
};

const warned = new Set<string>();

// __DEV__ is missing on a page without a React Native bundler.
const inDevelopment = () => typeof __DEV__ !== 'undefined' && __DEV__;

// Once per message and only in development.
export function warn(message: string): void {
  if (!inDevelopment() || warned.has(message)) return;
  warned.add(message);
  console.warn(`[codepad] completions: ${message}`);
}

function labelOf(value: unknown, field: string, fallback: string): string {
  if (typeof value === 'string') return value;
  if (value !== undefined && value !== null)
    warn(`labels.${field} has to be a string, the English text is used instead.`);
  return fallback;
}

const countOf = (n: number) => (n === 1 ? '1 suggestion' : `${n} suggestions`);
const COUNTS = Array.from({ length: COUNTED }, (_, i) => countOf(i + 1));
// The texts of a function that stays the same, so a render does not ask it a hundred times.
const counted = new WeakMap<object, string[]>();
// One number of each plural form, in the languages that have the most of them.
const PLURALS = [1, 2, 3, 6, 7, 11, 100];

function countsOf(count: CompletionLabels['count']): string[] {
  if (typeof count !== 'function') {
    if (count !== undefined && count !== null) warn('labels.count has to be a function.');
    return COUNTS;
  }
  const text = (n: number): string => {
    try {
      const value: unknown = count(n);
      if (typeof value === 'string') return value;
      warn('labels.count has to give a string, the English text is used instead.');
    } catch (error) {
      warn(`labels.count failed, the English text is used instead. ${textOf(error)}`);
    }
    return countOf(n);
  };
  const last = counted.get(count);
  // A function of the app can read its language from outside, which shows in one of these.
  if (last && PLURALS.every((n) => text(n) === last[n - 1])) return last;
  const texts = COUNTS.map((_, i) => text(i + 1));
  counted.set(count, texts);
  return texts;
}

// In the order of COMPLETION_KINDS.
function kindsOf(kinds: CompletionLabels['kinds']): string[] {
  const given = typeof kinds === 'object' && kinds !== null ? kinds : {};
  if (kinds !== undefined && kinds !== null && given !== kinds)
    warn('labels.kinds has to be an object, the English texts are used instead.');
  for (const name of Object.keys(given))
    if (!(COMPLETION_KINDS as readonly string[]).includes(name))
      warn(`"${name}" in labels.kinds is not a kind.`);
  return COMPLETION_KINDS.map((kind) =>
    labelOf(given[kind], `kinds.${kind}`, kind === 'text' ? '' : kind),
  );
}

/** The prop with its defaults filled in. Plain data, so two renders compare by what it holds. */
export function completionOptions(
  prop: boolean | StyledCompletionOptions | undefined,
  listens: boolean,
  platform: keyof typeof DRAWN = 'ios',
): NativeCompletionOptions {
  const asked = prop === true || (typeof prop === 'object' && prop !== null);
  const options = typeof prop === 'object' && prop !== null ? prop : {};
  const { builtIn, provider, triggerCharacters, minLength, labels } = options;
  const display: CompletionDisplay =
    options.display && DISPLAYS.includes(options.display) ? options.display : DEFAULT_DISPLAY;
  const length = typeof minLength === 'number' ? Math.trunc(minLength) : Number.NaN;
  // The keys of a list nobody sees would put in words nobody chose.
  const enabled = asked && (listens || DRAWN[platform].includes(display));
  return {
    enabled,
    builtIn: builtIn !== false,
    provider: typeof provider === 'function',
    // The core compares one character, so a longer trigger such as -> counts at its last one.
    triggerCharacters: Array.from(triggerCharacters ?? [], (trigger) =>
      String(trigger).slice(-1),
    ).join(''),
    minLength: Number.isNaN(length)
      ? DEFAULT_MIN_LENGTH
      : Math.min(Math.max(length, 1), MAX_MIN_LENGTH),
    display,
    labels:
      enabled && display !== 'none'
        ? {
            loading: labelOf(labels?.loading, 'loading', 'Loading suggestions'),
            empty: labelOf(labels?.empty, 'empty', 'No suggestions'),
            counts: countsOf(labels?.count),
            kinds: kindsOf(labels?.kinds),
            // A button without a text has no name.
            next: labelOf(labels?.next, 'next', '') || 'Next',
            done: labelOf(labels?.done, 'done', '') || 'Done',
          }
        : NO_LABELS,
  };
}

export function providerOf(
  prop: boolean | StyledCompletionOptions | undefined,
): CompletionProvider | undefined {
  return typeof prop === 'object' ? prop?.provider : undefined;
}

/** The app's listener, undefined for anything that is no function. */
export function listenerOf<T>(listener: T): T | undefined {
  return typeof listener === 'function' ? listener : undefined;
}

/** Whether an app's index can be a row it got. Anything else, such as the -1 of indexOf or an event, is none. */
export function isRow(index: unknown): index is number {
  return Number.isSafeInteger(index) && (index as number) >= 0 && (index as number) < SENT_ROWS;
}

// The text of anything a provider can throw.
function textOf(error: unknown): string {
  try {
    return String(error);
  } catch {
    return 'What it threw has no text.';
  }
}

// The offsets as ints of the core, or null for a range that says nothing.
function offsetsOf(range: unknown): Range | null {
  const { start, end } = (range ?? {}) as { start?: unknown; end?: unknown };
  if (typeof start !== 'number' || typeof end !== 'number') return null;
  // False for NaN too.
  if (!(start >= 0 && end >= start)) return null;
  return {
    start: Math.trunc(Math.min(start, INT32_MAX)),
    end: Math.trunc(Math.min(end, INT32_MAX)),
  };
}

function itemsOf(answer: CompletionAnswer): Completion[] {
  const items = Array.isArray(answer) ? answer : answer?.items;
  if (answer === null || answer === undefined) return [];
  if (!Array.isArray(items)) {
    warn('the provider has to answer with an array, { items } or null.');
    return [];
  }
  if (items.length <= MAX_ITEMS) return items;
  warn(`an answer holds at most ${MAX_ITEMS} items, the rest was left out.`);
  return items.slice(0, MAX_ITEMS);
}

/** An answer as the core reads it. The only place that checks what an app sends. asked is what it answers. */
export function packAnswer(
  answer: CompletionAnswer,
  asked?: { word: Range; caret: number },
): PackedAnswer {
  const ints: number[] = [];
  const texts: string[] = [];
  const kept: Completion[] = [];
  // Its length, -1 for a text that is not there.
  const add = (text: unknown, field: string): number => {
    if (typeof text === 'string') {
      texts.push(text);
      return text.length;
    }
    if (text !== undefined && text !== null) warn(`${field} has to be a string, it was left out.`);
    return -1;
  };
  for (const item of itemsOf(answer)) {
    if (typeof item?.label !== 'string' || item.label === '') {
      warn('an item without a label was left out.');
      continue;
    }
    kept.push(item);
    ints.push(
      add(item.label, 'label'),
      add(item.insertText, 'insertText'),
      add(item.detail, 'detail'),
      add(item.filterText, 'filterText'),
      add(item.sortText, 'sortText'),
    );
    const kind = item.kind ? COMPLETION_KINDS.indexOf(item.kind) : TEXT_KIND;
    if (kind < 0) warn(`"${item.kind}" is not a kind, the item counts as text.`);
    const { snippet } = item;
    if (snippet !== undefined && snippet !== null && typeof snippet !== 'boolean')
      warn('snippet has to be true or false, the text goes in to the letter.');
    const range = item.range ? offsetsOf(item.range) : null;
    if (item.range && !range) {
      warn('a range needs a start and an end in order, the typed word is replaced instead.');
    }
    const holds = !asked || !range || (range.start <= asked.caret && range.end >= asked.caret);
    if (!holds) warn('a range has to hold the caret, the typed word is replaced instead.');
    // What accepting replaces so far, which the next extra edit has to leave alone. Compared for the warning only.
    const taken = asked && inDevelopment() ? [(holds && range) || asked.word] : null;
    ints.push(
      kind < 0 ? TEXT_KIND : kind,
      snippet === true ? 1 : 0,
      range?.start ?? -1,
      range?.end ?? -1,
      0,
    );
    const count = ints.length - 1;
    if (!item.extraEdits) continue;
    for (const edit of Array.isArray(item.extraEdits) ? item.extraEdits : [null]) {
      const at = offsetsOf(edit?.range);
      if (!at || typeof edit?.text !== 'string') {
        warn('an extra edit needs a range in order and a text, it was left out.');
        continue;
      }
      if (taken?.some((other) => at.start < other.end && other.start < at.end))
        warn('an extra edit overlaps the word or another edit, the editor leaves it out.');
      taken?.push(at);
      ints.push(at.start, at.end, add(edit.text, 'text'));
      ints[count] = (ints[count] as number) + 1;
    }
  }
  const incomplete = !Array.isArray(answer) && !!answer?.incomplete;
  return { items: Int32Array.from(ints), text: texts.join(''), incomplete, kept };
}

/** Takes the requests of one editor to the app's provider, one at a time, and its answers back. */
export class CompletionRequests {
  private current: AbortController | null = null;
  // The answers sent last, the newest first.
  private answers: Completion[][] = [];
  // The list the app has now.
  private shown: { rows: NativeCompletionRow[]; items: Completion[] } = { rows: [], items: [] };

  constructor(
    private readonly provider: () => CompletionProvider | undefined,
    private readonly answer: (id: number, packed: PackedAnswer) => void,
  ) {}

  /** Aborts the request before. An id of 0 only aborts. */
  ask(request: NativeCompletionRequest): void {
    this.abort();
    const { id, start, end, line, column, word, textBefore, language, inside, reason, revision } =
      request;
    if (id === 0) return;
    const controller = new AbortController();
    this.current = controller;
    const asked = { word: { start, end }, caret: start + word.length };
    const send = (answer: CompletionAnswer) => this.send(controller, id, answer, asked);
    const failed = (error: unknown) => {
      // A provider that gives up on an aborted request did what it should.
      if (this.current !== controller) return;
      send(null);
      warn(`the provider failed. ${textOf(error)}`);
    };
    let answer: ReturnType<CompletionProvider>;
    try {
      answer = this.provider()?.({
        word,
        range: { start, end },
        position: { line, column },
        textBefore,
        language,
        inside,
        reason,
        revision,
        signal: controller.signal,
      });
      const promise = answer as Promise<CompletionAnswer> | null | undefined;
      if (typeof promise?.then === 'function') {
        promise.then(send, failed);
        return;
      }
    } catch (error) {
      failed(error);
      return;
    }
    send(answer as CompletionAnswer);
  }

  /** The app's own object, or the label and kind of a built-in word. */
  item(row: NativeCompletionRow): Completion {
    return this.own(row) ?? { label: row.label, kind: row.kind };
  }

  /** The items of a list. Rows that stay give the same objects, and the same array when nothing changed. */
  items(rows: NativeCompletionRow[]): Completion[] {
    const before = this.shown;
    const items = rows.map((row, i) => {
      const last = before.rows[i];
      const same = last?.index === row.index && last.label === row.label && last.kind === row.kind;
      return this.own(row) ?? (same ? (before.items[i] as Completion) : this.item(row));
    });
    const same =
      items.length === before.items.length && items.every((item, i) => item === before.items[i]);
    this.shown = { rows, items: same ? before.items : items };
    return this.shown.items;
  }

  close(): void {
    this.abort();
    this.answers = [];
  }

  private own({ index, label }: NativeCompletionRow): Completion | undefined {
    if (index < 0) return undefined;
    return this.answers.find((kept) => kept[index]?.label === label)?.[index];
  }

  private abort(): void {
    const { current } = this;
    // Cleared first, since a listener of the signal can end the provider's promise at once.
    this.current = null;
    current?.abort();
  }

  private send(
    controller: AbortController,
    id: number,
    answer: CompletionAnswer,
    asked: { word: Range; caret: number },
  ): void {
    if (this.current !== controller) return;
    this.current = null;
    let packed: PackedAnswer;
    let broken: string | null = null;
    try {
      packed = packAnswer(answer, asked);
    } catch (error) {
      packed = packAnswer(null);
      broken = textOf(error);
    }
    this.answers = [packed.kept, ...this.answers].slice(0, KEPT_ANSWERS);
    this.answer(id, packed);
    if (broken !== null) warn(`the answer could not be read. ${broken}`);
  }
}

/** The list as an app hears about it, null once it is closed. */
export function completionsEvent(
  { open, rows, total, selected, start, end, rect, loading }: NativeCompletions,
  requests: CompletionRequests,
): CompletionsEvent | null {
  if (!open) return null;
  return {
    items: requests.items(rows),
    total,
    selected,
    range: { start, end },
    rect,
    loading,
  };
}

/** The snippet as an app hears about it, null once it ended. */
export function snippetEvent({
  active,
  start,
  end,
  hasPrevious,
  last,
}: NativeSnippet): SnippetEvent | null {
  return active ? { range: { start, end }, hasPrevious, last } : null;
}

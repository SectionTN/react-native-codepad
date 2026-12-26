import {
  firstTokens,
  type GrammarJson,
  isToken,
  members,
  type Rule,
  ruleOf,
  type Token,
  token,
  unwrap,
} from './grammar-words.ts';
import { type Tok, tokenize } from './scm.ts';

export type { GrammarJson } from './grammar-words.ts';

// Only a branch moves the line it is on. The other two are about the lines below, as after Python's return.
const MOVING = new Set(['@indent.branch']);
const CLOSING = new Set([...MOVING, '@indent.dedent', '@indent.end']);
const SUFFIX = new Set(['?', '*', '+']);

/**
 * The tokens whose typing can close or continue a block, one trigger file line each: a token, or a token, a tab
 * and "i" when it ignores case. They are the literals captured as indent.branch, indent.dedent or indent.end, the
 * literals of the grammar rules of the nodes captured that way, and the words of labels such as case.
 */
export function indentTriggers(
  indents: string,
  grammar: GrammarJson | null,
  captures: ReadonlySet<string> = MOVING,
): string[] {
  const toks = tokenize(indents);
  const out = new Set<string>();
  for (let k = 0; k < toks.length; k++) {
    if (toks[k]!.t !== 'cap' || !captures.has(toks[k]!.v)) continue;
    const at = capturedAt(toks, k);
    if (at < 0) continue;
    const parent = firstChildOf(toks, at);
    const rule = parent && grammar ? ruleOf(grammar, parent) : undefined;
    if (rule && grammar) for (const t of firstTokens(rule, grammar)) out.add(line(t));
    for (const element of elements(toks, at)) {
      if (element.literal != null) out.add(element.literal);
      else if (element.type && grammar) literals(ruleOf(grammar, element.type), grammar, out);
    }
  }
  for (const word of compared(toks, captures)) out.add(word);
  if (grammar) {
    for (const type of begins(toks)) labels(type, grammar, out);
  }
  return [...out].sort();
}

/**
 * The lines of indent-triggers.txt: the triggers, then the pairs of tokens that open and close code. not names words the
 * query captures like a branch though they open a declaration of their own, as Swift's init does.
 */
export function indentTokens(
  indents: string,
  grammar: GrammarJson | null,
  not: readonly string[] = [],
): string[] {
  const left = (captures: ReadonlySet<string>) =>
    indentTriggers(indents, grammar, captures).filter((word) => !not.includes(word));
  const triggers = left(MOVING);
  return grammar ? [...triggers, ...indentPairs(grammar, new Set(left(CLOSING)))] : triggers;
}

const MIRROR: Record<string, string> = { ')': '(', ']': '[', '}': '{', '>': '<' };
const WORD = /^\p{L}/u;
// A sign that ends or splits statements encloses nothing.
const SEPARATOR = /^[;,:.=]$/;

const line = (t: Token) => (t.ignoreCase ? `${t.text}\ti` : t.text);

/**
 * The tokens that open code another token has to close, one trigger file line each: the opener's node type, a tab, "o"
 * ("oi" when the closer ignores case), a tab and the text that closes it. A bracket closes the last token before it in
 * its rule that holds its mirror. A word the indents query names closes the last word before it with something in
 * between. A separator after the closer does not count, and Fin Pour closes as two words.
 */
export function indentPairs(grammar: GrammarJson, triggers: Set<string>): string[] {
  const found: Pair[] = [];
  const visit = (rule: Rule | undefined): void => {
    // A token is one node, so nothing inside it opens or closes.
    if (!rule || isToken(rule)) return;
    if (rule.type === 'SEQ') {
      const pair = pairOf(rule, grammar, triggers);
      if (pair) found.push(pair);
    }
    for (const member of rule.members ?? []) visit(member);
    visit(rule.content);
  };
  for (const rule of Object.values(grammar.rules)) visit(rule as Rule);
  // A block that spells its return before its end opened earlier, with the word that opens the block elsewhere.
  const pairs = found.filter(
    (pair) =>
      !found.some((other) => other.close === pair.close && pair.earlier.includes(other.open)),
  );
  return [...new Set(pairs.map((pair) => `${pair.open}\t${pair.flag}\t${pair.close}`))].sort();
}

// earlier holds the types of the words before the opener in its rule.
type Pair = { open: string; flag: 'o' | 'oi'; close: string; earlier: string[] };

function pairOf(rule: Rule, grammar: GrammarJson, triggers: Set<string>): Pair | null {
  const all = members(rule, grammar);
  while (all.length > 0 && all.at(-1) === null) all.pop();
  const tokens = all.map((member) => (member ? token(member, grammar) : null));
  const isWord = (t: Token | null | undefined): t is Token => t != null && WORD.test(t.text);
  const isCloser = (t: Token | null | undefined): t is Token => isWord(t) && triggers.has(line(t));
  let end = tokens.length - 1;
  while (end > 0 && tokens[end] && SEPARATOR.test(tokens[end]!.text)) end--;
  const last = tokens[end];
  if (!last) return null;
  const mirror = MIRROR[last.text.at(-1) ?? ''];
  if (mirror) {
    const open = tokens
      .slice(0, end)
      .reverse()
      .find((t) => t?.text.includes(mirror));
    return open ? { open: open.type, flag: 'o', close: last.text, earlier: [] } : null;
  }
  if (!isWord(last)) return null;
  // The words that close together, from the first one the query names.
  let start = end;
  while (isWord(tokens[start - 1])) start--;
  while (start <= end && !isCloser(tokens[start])) start++;
  if (start > end) return null;
  let open = start - 2;
  while (open >= 0 && !isWord(tokens[open])) open--;
  if (open < 0) return null;
  while (isWord(tokens[open - 1])) open--;
  const close = tokens.slice(start, end + 1) as Token[];
  const flag = close.some((t) => t.ignoreCase) ? 'oi' : 'o';
  const earlier = tokens.slice(0, open).flatMap((t) => (isWord(t) ? t.type : []));
  return { open: tokens[open]!.type, flag, close: close.map((t) => t.text).join(' '), earlier };
}

type Element = { literal?: string; type?: string };

// Where the element a capture belongs to ends, past its quantifier and other captures.
function capturedAt(toks: Tok[], capture: number): number {
  let at = capture - 1;
  while (at >= 0 && (toks[at]!.t === 'cap' || (toks[at]!.t === 'word' && SUFFIX.has(toks[at]!.v))))
    at--;
  return at;
}

/** The strings and node types the capture at this token marks. */
export function capturedElements(toks: Tok[], capture: number): Element[] {
  const at = capturedAt(toks, capture);
  return at < 0 ? [] : elements(toks, at);
}

// The query elements that end at toks[at]: one string or node, or each element of an alternation.
function elements(toks: Tok[], at: number): Element[] {
  const tok = toks[at]!;
  if (tok.t === 'str') return [{ literal: tok.v }];
  if (tok.t === 'close') return [node(toks, opening(toks, at, 'open'))];
  if (tok.t !== 'lclose') return [];
  const open = opening(toks, at, 'lopen');
  const out: Element[] = [];
  for (let k = open + 1; k < at; k++) {
    const t = toks[k]!;
    if (t.t === 'str') out.push({ literal: t.v });
    else if (t.t === 'open' || t.t === 'lopen') {
      if (t.t === 'open') out.push(node(toks, k));
      k = closing(toks, k);
    }
  }
  return out;
}

// The node types captured as indent.begin.
function begins(toks: Tok[]): string[] {
  return toks.flatMap((tok, k) =>
    tok.t === 'cap' && tok.v === '@indent.begin'
      ? elements(toks, k - 1).flatMap((element) => element.type ?? [])
      : [],
  );
}

// Adds the words a label starts with, the case and default of a switch: a rule with a colon whose statements sit right in
// it, so the next label only leaves them by moving back.
function labels(type: string, grammar: GrammarJson, out: Set<string>): void {
  const rule = ruleOf(grammar, type);
  if (!rule) return;
  const all = members(rule, grammar);
  const colon = all.findIndex((m) => m && (unwrap(m).members ?? [m]).some((c) => c.value === ':'));
  if (colon < 1) return;
  const after = all[colon + 1];
  if (after !== null && !after?.type?.startsWith('REPEAT')) return;
  for (const t of firstTokens(rule, grammar)) if (WORD.test(t.text)) out.add(line(t));
}

// The node type whose first child toks[at] is, for a wildcard after an anchor as in (switch_entry . _ @indent.branch).
function firstChildOf(toks: Tok[], at: number): string | null {
  if (toks[at]!.t !== 'word' || toks[at]!.v !== '_') return null;
  const [open, type, anchor] = toks.slice(Math.max(at - 3, 0), at);
  const anchored = open?.t === 'open' && type?.t === 'word' && anchor?.v === '.';
  return anchored ? type.v : null;
}

function node(toks: Tok[], open: number): Element {
  const head = toks[open + 1];
  if (head?.t === 'str') return { literal: head.v };
  if (head?.t !== 'word' || head.v === '_' || head.v === 'ERROR' || head.v === 'MISSING') return {};
  return { type: head.v };
}

function opening(toks: Tok[], close: number, kind: 'open' | 'lopen'): number {
  let depth = 0;
  for (let k = close; k >= 0; k--) {
    const t = toks[k]!.t;
    if (t === 'close' || t === 'lclose') depth++;
    else if (t === 'open' || t === 'lopen') {
      depth--;
      if (depth === 0) return t === kind ? k : -1;
    }
  }
  return -1;
}

function closing(toks: Tok[], open: number): number {
  let depth = 0;
  for (let k = open; k < toks.length; k++) {
    const t = toks[k]!.t;
    if (t === 'open' || t === 'lopen') depth++;
    else if (t === 'close' || t === 'lclose') {
      depth--;
      if (depth === 0) return k;
    }
  }
  return toks.length - 1;
}

// Adds the literals of one rule without following the rules it names.
function literals(rule: Rule | undefined, grammar: GrammarJson, out: Set<string>): void {
  if (!rule || rule.type === 'SYMBOL') return;
  const known = rule.type === 'PATTERN' || rule.type === 'STRING' || rule.type === 'ALIAS';
  if (known) {
    const word = token(
      rule.type === 'PATTERN' ? { type: 'ALIAS', named: true, value: '', content: rule } : rule,
      grammar,
    );
    if (word && word.text.length > 0) out.add(line(word));
    return;
  }
  for (const member of rule.members ?? []) literals(member, grammar, out);
  literals(rule.content, grammar, out);
}

// The words a predicate compares a closing capture to, as in (#any-of? @indent.branch "FinSi" "Sinon").
function compared(toks: Tok[], captures: ReadonlySet<string>): string[] {
  return toks.flatMap((tok, k) => {
    const names = tok.t === 'open' && /^#(any-of|eq)\?$/.test(toks[k + 1]?.v ?? '');
    if (!names || !captures.has(toks[k + 2]?.v ?? '')) return [];
    const end = toks.findIndex((t, i) => i > k && t.t === 'close');
    return toks.slice(k + 3, end).flatMap((t) => (t.t === 'str' ? t.v : []));
  });
}

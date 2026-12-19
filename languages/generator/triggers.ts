import { type Tok, tokenize } from './scm.ts';

/** The rules of a tree-sitter src/grammar.json, as far as the trigger set reads them. */
export type GrammarJson = { rules: Record<string, unknown> };

type Rule = {
  type?: string;
  value?: unknown;
  flags?: string;
  members?: Rule[];
  content?: Rule;
};

const CLOSING = new Set(['@indent.branch', '@indent.dedent', '@indent.end']);
const SUFFIX = new Set(['?', '*', '+']);

/**
 * The tokens whose typing can close or continue a block, one trigger file line each: a token, or a token, a tab
 * and "i" when it ignores case. They are the literals captured as indent.branch, indent.dedent or indent.end,
 * plus the literals of the grammar rules of the nodes captured that way.
 */
export function indentTriggers(indents: string, grammar: GrammarJson | null): string[] {
  const toks = tokenize(indents);
  const out = new Set<string>();
  for (let k = 0; k < toks.length; k++) {
    if (toks[k]!.t !== 'cap' || !CLOSING.has(toks[k]!.v)) continue;
    let at = k - 1;
    while (
      at >= 0 &&
      (toks[at]!.t === 'cap' || (toks[at]!.t === 'word' && SUFFIX.has(toks[at]!.v)))
    )
      at--;
    if (at < 0) continue;
    for (const element of elements(toks, at)) {
      if (element.literal != null) out.add(element.literal);
      else if (element.type && grammar)
        literals(grammar.rules[element.type] as Rule | undefined, out);
    }
  }
  return [...out].sort();
}

type Element = { literal?: string; type?: string };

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
function literals(rule: Rule | undefined, out: Set<string>): void {
  if (!rule) return;
  if (rule.type === 'STRING' && typeof rule.value === 'string' && rule.value.length > 0)
    out.add(rule.value);
  else if (rule.type === 'PATTERN' && typeof rule.value === 'string') {
    const word = patternWord(rule.value, rule.flags ?? '');
    if (word) out.add(`${word}\ti`);
  } else if (rule.type === 'SYMBOL') return;
  for (const member of rule.members ?? []) literals(member, out);
  if (rule.content) literals(rule.content, out);
}

// The word a pattern spells in either case, from [eE][nN][dD] or a letters-only pattern with the i flag.
function patternWord(pattern: string, flags: string): string | null {
  if (flags.includes('i') && /^[A-Za-z]+$/.test(pattern)) return pattern.toLowerCase();
  const parts = pattern.match(/\[([A-Za-z])([A-Za-z])\]|[A-Za-z]/g);
  if (!parts || parts.join('') !== pattern) return null;
  let word = '';
  for (const part of parts) {
    if (part.length === 1) word += part.toLowerCase();
    else {
      const a = part[1]!;
      const b = part[2]!;
      if (a.toLowerCase() !== b.toLowerCase() || a === b) return null;
      word += a.toLowerCase();
    }
  }
  return word.length > 0 ? word : null;
}

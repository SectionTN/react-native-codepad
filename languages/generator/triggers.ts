import { type Tok, tokenize } from './scm.ts';

/** The rules of a tree-sitter src/grammar.json, as far as the trigger set reads them. */
export type GrammarJson = { rules: Record<string, unknown> };

type Rule = {
  type?: string;
  name?: string;
  named?: boolean;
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
 * plus the literals of the grammar rules of the nodes captured that way. The pairs of tokens that open and close code
 * follow them.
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
    const parent = firstChildOf(toks, at);
    if (parent && grammar) firstTokens(grammar.rules[parent] as Rule | undefined, grammar, out);
    for (const element of elements(toks, at)) {
      if (element.literal != null) out.add(element.literal);
      else if (element.type && grammar)
        literals(grammar.rules[element.type] as Rule | undefined, out);
    }
  }
  if (grammar)
    for (const type of begins(toks)) labels(grammar.rules[type] as Rule | undefined, grammar, out);
  return [...[...out].sort(), ...(grammar ? pairs(grammar, out) : [])];
}

type Token = { type: string; text: string };

const MIRROR: Record<string, string> = { ')': '(', ']': '[', '}': '{', '>': '<' };

/**
 * The tokens that open code another token has to close, one trigger file line each: the opener's node type, a tab,
 * "o", a tab and the text that closes it. A bracket closes the last token before it in its rule that holds the bracket's
 * mirror. A word closes the last word before it with something in between, when the indents query names it.
 */
function pairs(grammar: GrammarJson, triggers: Set<string>): string[] {
  const out = new Set<string>();
  const visit = (rule: Rule | undefined): void => {
    if (!rule) return;
    if (rule.type === 'SEQ') {
      const members = required(rule);
      const tokens = members.map((member) => (member ? token(member, grammar) : null));
      const close = tokens.at(-1)?.text ?? '';
      const mirror = MIRROR[close.at(-1) ?? ''];
      const word = /^\p{L}/u;
      let open: Token | null | undefined;
      if (mirror) open = tokens.slice(0, -1).findLast((t) => t?.text.includes(mirror));
      else if (word.test(close) && (triggers.has(close) || triggers.has(`${close}\ti`))) {
        open = tokens.slice(0, -2).findLast((t) => t && word.test(t.text));
      }
      if (open) out.add(`${open.type}\to\t${close}`);
    }
    for (const member of rule.members ?? []) visit(member);
    visit(rule.content);
  };
  for (const rule of Object.values(grammar.rules)) visit(rule as Rule);
  return [...out].sort();
}

const WRAPPERS = new Set(['FIELD', 'PREC', 'PREC_LEFT', 'PREC_RIGHT', 'PREC_DYNAMIC', 'RESERVED']);

// The members of a sequence, nested sequences flattened, null for one that may be left out. Those at the end are dropped.
function required(rule: Rule): (Rule | null)[] {
  const flat = (r: Rule): (Rule | null)[] => {
    let inner = r;
    while (inner.content && WRAPPERS.has(inner.type ?? '')) inner = inner.content;
    if (inner.type === 'SEQ') return (inner.members ?? []).flatMap(flat);
    if (inner.type === 'CHOICE' && inner.members?.some((m) => m.type === 'BLANK')) return [null];
    return [inner];
  };
  const out = flat(rule);
  while (out.length > 0 && out.at(-1) === null) out.pop();
  return out;
}

// The node type and the text of a member that is one word or sign, or null.
function token(rule: Rule, grammar: GrammarJson): Token | null {
  if (rule.type === 'STRING') return { type: rule.value as string, text: rule.value as string };
  if (rule.type === 'ALIAS') {
    const value = rule.value as string;
    return rule.named ? null : { type: value, text: value };
  }
  if (rule.type === 'TOKEN' || rule.type === 'IMMEDIATE_TOKEN')
    return token(rule.content!, grammar);
  if (rule.type !== 'SYMBOL' || !rule.name || rule.name.startsWith('_')) return null;
  let word = grammar.rules[rule.name] as Rule | undefined;
  while (word?.content) word = word.content;
  if (typeof word?.value !== 'string') return null;
  const text = word.type === 'STRING' ? word.value : patternWord(word.value, word.flags ?? '');
  return text ? { type: rule.name, text } : null;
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

// The node types captured as indent.begin.
function begins(toks: Tok[]): string[] {
  return toks.flatMap((tok, k) =>
    tok.t === 'cap' && tok.v === '@indent.begin'
      ? elements(toks, k - 1).flatMap((element) => element.type ?? [])
      : [],
  );
}

// Adds the words a label starts with, the case and default of a switch: a rule with a colon, then statements that sit
// right in it, so the next label only leaves them by moving back.
function labels(rule: Rule | undefined, grammar: GrammarJson, out: Set<string>): void {
  const members = rule ? sequence(rule) : [];
  const colon = members.findIndex((m) => m.type === 'STRING' && m.value === ':');
  const statements = /^REPEAT|^CHOICE$/.test(unwrap(members[colon + 1] ?? {}).type ?? '');
  if (colon < 1 || !statements) return;
  const words = new Set<string>();
  firstTokens(members[0], grammar, words);
  for (const word of words) if (/^\p{L}/u.test(word)) out.add(word);
}

function unwrap(rule: Rule): Rule {
  let inner = rule;
  while (inner.content && WRAPPERS.has(inner.type ?? '')) inner = inner.content;
  return inner;
}

function sequence(rule: Rule): Rule[] {
  const inner = unwrap(rule);
  return inner.type === 'SEQ' ? (inner.members ?? []).flatMap(sequence) : [inner];
}

// The node type whose first child toks[at] is, for a wildcard after an anchor as in (switch_entry . _ @indent.branch).
function firstChildOf(toks: Tok[], at: number): string | null {
  if (toks[at]!.t !== 'word' || toks[at]!.v !== '_') return null;
  const [open, type, anchor] = toks.slice(Math.max(at - 3, 0), at);
  const anchored = open?.t === 'open' && type?.t === 'word' && anchor?.v === '.';
  return anchored ? type.v : null;
}

// Adds the words and signs a rule can start with, past what may be left out.
function firstTokens(rule: Rule | undefined, grammar: GrammarJson, out: Set<string>): void {
  if (!rule) return;
  if (rule.type === 'SEQ') {
    for (const member of rule.members ?? []) {
      if (member.type === 'CHOICE' && member.members?.some((m) => m.type === 'BLANK')) continue;
      firstTokens(member, grammar, out);
      return;
    }
  } else if (rule.type === 'CHOICE') {
    for (const member of rule.members ?? []) firstTokens(member, grammar, out);
  } else if (rule.type === 'STRING') {
    out.add(rule.value as string);
  } else if (rule.type === 'SYMBOL') {
    // A keyword the scanner reads has no rule, only its name.
    const external = grammar.rules[rule.name ?? '']
      ? null
      : /^([a-z]+)_keyword$/.exec(rule.name ?? '');
    const known = token(rule, grammar);
    if (external) out.add(external[1]!);
    else if (known) out.add(known.text);
  } else firstTokens(rule.content, grammar, out);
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

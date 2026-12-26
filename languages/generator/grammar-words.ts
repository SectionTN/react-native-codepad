/** The rules of a tree-sitter src/grammar.json, as far as the generator needs them. */
export type GrammarJson = {
  rules: Record<string, unknown>;
  extras?: unknown[];
  supertypes?: string[];
  inline?: string[];
};

export type Rule = {
  type?: string;
  name?: string;
  named?: boolean;
  value?: unknown;
  flags?: string;
  members?: Rule[];
  content?: Rule;
};

/** One word or sign of a grammar: the type of its node, its text, and whether it is read in either case. */
export type Token = { type: string; text: string; ignoreCase: boolean };

const WRAPPERS = new Set(['FIELD', 'PREC', 'PREC_LEFT', 'PREC_RIGHT', 'PREC_DYNAMIC', 'RESERVED']);
const TOKENS = new Set(['TOKEN', 'IMMEDIATE_TOKEN']);
// Hidden rules inlined into the one that names them, at most this deep.
const HIDDEN_DEPTH = 4;

export const isToken = (rule: Rule) => TOKENS.has(rule.type ?? '');

export function ruleOf(grammar: GrammarJson, name: string | undefined): Rule | undefined {
  return Object.hasOwn(grammar.rules, name ?? '')
    ? (grammar.rules[name as string] as Rule)
    : undefined;
}

export function unwrap(rule: Rule): Rule {
  let inner = rule;
  while (inner.content && WRAPPERS.has(inner.type ?? '')) inner = inner.content;
  return inner;
}

const isOptional = (rule: Rule) =>
  rule.type === 'CHOICE' && (rule.members ?? []).some((member) => member.type === 'BLANK');

/** The members of a rule in order, sequences and hidden rules flattened, null for one that may be left out. */
export function members(rule: Rule, grammar: GrammarJson, depth = 0): (Rule | null)[] {
  const inner = unwrap(rule);
  if (inner.type === 'SEQ')
    return (inner.members ?? []).flatMap((member) => members(member, grammar, depth));
  if (isOptional(inner)) return [null];
  if (inner.type === 'SYMBOL' && inner.name?.startsWith('_') && depth < HIDDEN_DEPTH) {
    const hidden = ruleOf(grammar, inner.name);
    if (hidden && unwrap(hidden).type === 'SEQ') return members(hidden, grammar, depth + 1);
  }
  return [inner];
}

/** The word or sign a rule is, or null when it is more than one. */
export function token(rule: Rule, grammar: GrammarJson): Token | null {
  const inner = unwrap(rule);
  if (inner.type === 'STRING') return plain(inner.value as string);
  if (inner.content && isToken(inner)) return token(inner.content, grammar);
  if (inner.type === 'ALIAS') {
    const value = inner.value as string;
    const word = inner.content ? spelled(inner.content) : null;
    if (inner.named) return word && { ...word, type: value };
    return { type: value, text: value, ignoreCase: word?.ignoreCase ?? false };
  }
  if (inner.type !== 'SYMBOL' || !inner.name || inner.name.startsWith('_')) return null;
  const named = ruleOf(grammar, inner.name);
  if (named) {
    const word = spelled(named);
    return word && { ...word, type: inner.name };
  }
  // A keyword the scanner reads has no rule, only its name.
  const keyword = /^([a-z]+)_keyword$/.exec(inner.name)?.[1];
  return keyword ? { type: inner.name, text: keyword, ignoreCase: false } : null;
}

const plain = (text: string): Token => ({ type: text, text, ignoreCase: false });

// The word a token rule spells, through its wrappers.
function spelled(rule: Rule): Token | null {
  let inner = rule;
  while (inner.content && (WRAPPERS.has(inner.type ?? '') || isToken(inner))) inner = inner.content;
  if (typeof inner.value !== 'string') return null;
  if (inner.type === 'STRING') return plain(inner.value);
  return inner.type === 'PATTERN' ? patternWord(inner.value, inner.flags ?? '') : null;
}

const LETTERS = /^[\p{L}\d_]+$/u;

/** The word a pattern spells, from [eE][nN][dD], or letters that an i flag reads in either case. */
export function patternWord(pattern: string, flags: string): Token | null {
  const inline = pattern.startsWith('(?i)');
  const body = inline ? pattern.slice(4) : pattern;
  if (inline || flags.includes('i')) {
    return LETTERS.test(body) ? { type: body, text: body.toLowerCase(), ignoreCase: true } : null;
  }
  const parts = body.match(/\[[\p{L}\d_]{2}\]|[\p{L}\d_]/gu);
  if (!parts || parts.join('') !== body) return null;
  let text = '';
  let ignoreCase = false;
  for (const part of parts) {
    const [a, b] = part.length === 1 ? [part, part] : [part[1] as string, part[2] as string];
    if (a.toLowerCase() !== b.toLowerCase()) return null;
    ignoreCase ||= a !== b;
    text += a !== b ? a.toLowerCase() : a;
  }
  return { type: body, text, ignoreCase };
}

/** The words and signs a rule can start with, past what may be left out. */
export function firstTokens(rule: Rule, grammar: GrammarJson): Token[] {
  const inner = unwrap(rule);
  if (inner.type === 'CHOICE')
    return (inner.members ?? []).flatMap((member) => firstTokens(member, grammar));
  if (inner.type === 'SEQ') {
    const first = (inner.members ?? []).find((member) => !isOptional(unwrap(member)));
    return first ? firstTokens(first, grammar) : [];
  }
  const word = token(inner, grammar);
  return word ? [word] : [];
}

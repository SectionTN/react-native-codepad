import type { GrammarEntry } from './entry.ts';
import {
  type GrammarJson,
  isToken,
  patternWord,
  type Rule,
  ruleOf,
  unwrap,
} from './grammar-words.ts';
import { splitPatterns, type Tok, tokenize } from './scm.ts';
import { capturedElements } from './triggers.ts';

// The captures of a highlights query that mark a name, by their first part.
const NAMES = new Set(
  'attribute constant constructor field function label method module namespace parameter property tag type variable'.split(
    ' ',
  ),
);
const SIGNS = ['$', '-'];
// A longer expression belongs to no name, and one that nests keeps doubling.
const MAX_SOURCE = 10_000;
// A quote or a bracket at the end of a token opens or closes something, it is no part of a word.
const NO_SIGN = /[\s()[\]{}<>"'`\\]/;

/** What grammars.json says about a grammar that its files do not. */
export type Given = Pick<
  GrammarEntry,
  'after' | 'notNames' | 'notWords' | 'signs' | 'text' | 'words'
>;

/** The lines of completions.txt: the words of a grammar, then its settings, each a key and its values split by tabs. */
export function completionLines(
  highlights: string,
  grammar: GrammarJson | null,
  given: Given = {},
): string[] {
  const toks = tokenize(highlights);
  const captured = capturedTypes(
    toks,
    (parts) => NAMES.has(parts[0]!) && !parts.includes('builtin'),
  );
  for (const type of captured) if (type.startsWith('keyword_')) captured.delete(type);
  const read = grammar && new Reading(grammar);
  const names = [
    ...new Set([...captured].flatMap((type) => (read ? read.leaves(type) : type))),
  ].filter((type) => !given.notNames?.includes(type));
  const texts = read
    ? read.words(capturedTypes(toks, (parts) => parts[0] === 'keyword'))
    : quoted(toks);
  const signs =
    given.signs ?? SIGNS.filter((sign) => names.some((type) => read?.takes(type, sign))).join('');
  const words = new Set([
    ...texts.filter((text) => isWord(text, signs)),
    ...builtins(highlights).filter((text) => isNameLike(text, signs)),
    ...(given.words ?? []),
  ]);
  for (const word of given.notWords ?? []) words.delete(word);
  // The bare word is the one to offer where a grammar has both, as return and return@.
  const lines = [...words].filter((word) => {
    const bare = word.replace(/\P{ID_Continue}+$/u, '');
    return bare === word || !words.has(bare);
  });
  lines.sort();
  if (names.length > 0) lines.push(['names', ...names.sort()].join('\t'));
  if (signs !== '') lines.push(`signs\t${signs}`);
  const types = read?.types();
  for (const type of given.text ?? [])
    if (types && !types.has(type)) throw new Error(`text: the grammar has no node ${type}`);
  if (given.text?.length) lines.push(['text', ...given.text].join('\t'));
  const dot = words.size > 0 && (read ? read.hasToken('.') : texts.includes('.'));
  for (const [token, allowed] of Object.entries(given.after ?? (dot ? { '.': [] } : {}))) {
    const unknown = allowed.find((word) => !words.has(word));
    if (unknown) throw new Error(`after ${token}: ${unknown} is no word of the list`);
    lines.push(['after', token, ...allowed].join('\t'));
  }
  return lines;
}

/** The node types a grammar has, for a list an author wrote. */
export function nodeTypes(grammar: GrammarJson): Set<string> {
  return new Reading(grammar).types();
}

// A name with signs around it as in @media, and a dash inside as in non-sealed.
function isWord(text: string, signs: string): boolean {
  const [, front, word, back] = /^(\P{ID_Continue}*)(.*?)(\P{ID_Continue}*)$/su.exec(text)!;
  return isNameLike(word!, `-${signs}`) && !NO_SIGN.test(`${front}${back}`);
}

// Two units or more that a name can hold, with a letter among them and no digit first.
function isNameLike(text: string, signs: string): boolean {
  const units = [...text];
  const plain = units.filter((u) => /\p{ID_Continue}/u.test(u));
  return (
    plain.length > 1 &&
    /^\P{Nd}/u.test(text) &&
    /\p{L}/u.test(text) &&
    // The core reads one UTF-16 unit at a time.
    units.every((u) => u.length === 1 && (plain.includes(u) || signs.includes(u)))
  );
}

// The names a query compares a built-in capture to, in a list or in a pattern that is a plain list.
function builtins(highlights: string): string[] {
  return splitPatterns(highlights).flatMap(({ predicates }) =>
    predicates.flatMap(({ name, args: [capture, ...rest] }) => {
      if (capture?.kind !== 'capture' || !capture.value.endsWith('.builtin')) return [];
      const texts = rest.filter((arg) => arg.kind === 'string').map((arg) => arg.value);
      if (name === 'any-of?' || name === 'eq?') return texts;
      const list =
        name === 'match?' && /^\^(?:\((?:\?:)?([^()]*)\)|([^()|]*))\$$/.exec(texts[0] ?? '');
      const words = list ? (list[1] ?? list[2]!).split('|') : [];
      return words.every((word) => isNameLike(word, '')) ? words : [];
    }),
  );
}

function capturedTypes(toks: Tok[], wanted: (parts: string[]) => boolean): Set<string> {
  const out = new Set<string>();
  toks.forEach((tok, k) => {
    if (tok.t !== 'cap' || !wanted(tok.v.slice(1).split('.'))) return;
    for (const { type } of capturedElements(toks, k)) if (type) out.add(type);
  });
  return out;
}

// The strings a query matches, without those its predicates compare.
function quoted(toks: Tok[]): string[] {
  const inPredicate: boolean[] = [];
  return toks.flatMap((tok, k) => {
    if (tok.t === 'open') inPredicate.push(toks[k + 1]?.t === 'pred');
    else if (tok.t === 'close') inPredicate.pop();
    return tok.t === 'str' && !inPredicate.at(-1) ? tok.v : [];
  });
}

// What the rules that the first one reaches say about words and nodes.
class Reading {
  private readonly grammar: GrammarJson;
  private readonly rules = new Map<string, Rule>();
  // The rules given another node type, by that type.
  private readonly aliases = new Map<string, Rule[]>();
  // The rules whose node can have no child.
  private readonly childless = new Set<string>();
  private readonly patterns = new Map<string, RegExp[]>();
  // What hidden rules wrap, null while one is being read. A rule read inside another may miss a part, so each reading starts empty.
  private readonly wraps = new Map<string, string[] | null>();
  // The expressions of hidden rules, in the same way.
  private readonly sources = new Map<string, string | null>();
  // The tokens only the scanner reads.
  private readonly scanned = new Set<string>();
  // The rules that are no node of the tree though their name does not say so.
  private readonly unseen: Set<string>;

  constructor(grammar: GrammarJson) {
    this.grammar = grammar;
    this.unseen = new Set([...(grammar.supertypes ?? []), ...(grammar.inline ?? [])]);
    this.reach(Object.keys(grammar.rules)[0]);
    for (const extra of grammar.extras ?? []) this.scan(extra as Rule);
    for (let grew = true; grew; ) {
      grew = false;
      for (const [name, rule] of this.rules) {
        if (this.childless.has(name) || !this.canBeEmpty(rule, true)) continue;
        this.childless.add(name);
        grew = true;
      }
    }
  }

  private reach(name: string | undefined): void {
    const rule = ruleOf(this.grammar, name);
    if (!rule && name) this.scanned.add(name);
    if (!rule || this.rules.has(name!)) return;
    this.rules.set(name!, rule);
    this.scan(rule);
  }

  private isHidden(name: string): boolean {
    return name.startsWith('_') || this.unseen.has(name);
  }

  types(): Set<string> {
    const all = [...this.rules.keys(), ...this.aliases.keys(), ...this.scanned];
    return new Set(all.filter((name) => !this.isHidden(name)));
  }

  /** True when the grammar has this text as a token of its own, not only inside one as the dot of a number. */
  hasToken(text: string): boolean {
    const has = (rule: Rule | undefined, inToken: boolean): boolean => {
      if (!rule) return false;
      if (rule.type === 'STRING') return rule.value === text;
      const inside = inToken || isToken(rule);
      if (inside && /^(SEQ|REPEAT1?)$/.test(rule.type ?? '')) return false;
      return has(rule.content, inside) || (rule.members ?? []).some((each) => has(each, inside));
    };
    return [...this.rules.values()].some((rule) => has(rule, false));
  }

  private scan(rule: Rule | undefined): void {
    if (!rule) return;
    if (rule.type === 'SYMBOL') this.reach(rule.name);
    if (rule.type === 'ALIAS' && rule.named) {
      const value = rule.value as string;
      this.aliases.set(value, [...(this.aliases.get(value) ?? []), rule.content!]);
    }
    for (const member of rule.members ?? []) this.scan(member);
    this.scan(rule.content);
  }

  // True when nothing the rule reads has to be a visible child. A rule that is one token is a node of its own.
  private canBeEmpty(rule: Rule, whole = false): boolean {
    const inner = unwrap(rule);
    const all = inner.members ?? [];
    switch (inner.type) {
      case 'STRING':
        return whole;
      case 'SYMBOL':
        return (
          this.isHidden(inner.name!) &&
          (!this.rules.has(inner.name!) || this.childless.has(inner.name!))
        );
      case 'ALIAS':
        return false;
      case 'SEQ':
        return all.every((member) => this.canBeEmpty(member));
      case 'CHOICE':
        return all.some((member) => this.canBeEmpty(member));
      case 'REPEAT1':
        return this.canBeEmpty(inner.content!);
      default:
        return true;
    }
  }

  // What a node of this type is made from: its own rule, and those aliased to it. null is a token of the scanner.
  private bodies(type: string): (Rule | null)[] {
    const own = this.rules.get(type);
    const aliased = (this.aliases.get(type) ?? []).flatMap((content) => this.renamed(content));
    return own ? [own, ...aliased] : aliased;
  }

  // An alias of a choice renames each node of the choice.
  private renamed(content: Rule): (Rule | null)[] {
    const inner = unwrap(content);
    if (inner.type === 'SYMBOL') return [this.rules.get(inner.name!) ?? null];
    if (inner.type === 'BLANK' || inner.type === 'ALIAS') return [];
    return inner.members ? inner.members.flatMap((member) => this.renamed(member)) : [inner];
  }

  private isLeaf(body: Rule | null): boolean {
    return !body || this.canBeEmpty(body, true);
  }

  private canBeLeaf(type: string): boolean {
    const bodies = this.bodies(type);
    return bodies.length === 0 || bodies.some((body) => this.isLeaf(body));
  }

  /** The type itself when its node can have no child, and the names right under it or under a node that wraps one. */
  leaves(type: string): string[] {
    const found = new Set<string>(this.canBeLeaf(type) ? [type] : []);
    const seen = new Set<string>();
    const enter = (name: string): void => {
      if (seen.has(name)) return;
      seen.add(name);
      if (!name.startsWith('keyword_') && this.readsNames(name)) found.add(name);
      for (const body of this.bodies(name))
        for (const inner of body ? this.wrappedBy(body) : []) enter(inner);
    };
    const visit = (rule: Rule | null | undefined): void => {
      if (!rule) return;
      const name = rule.name ?? '';
      if (rule.type === 'ALIAS') {
        if (rule.named) enter(rule.value as string);
      } else if (rule.type !== 'SYMBOL') {
        for (const member of rule.members ?? []) visit(member);
        visit(rule.content);
      } else if (!this.isHidden(name)) enter(name);
      else if (!seen.has(name)) {
        seen.add(name);
        visit(this.rules.get(name));
      }
    };
    for (const body of this.bodies(type)) visit(body);
    return [...found];
  }

  private wrappedBy(body: Rule): string[] {
    this.wraps.clear();
    return this.wrapped(body) ?? [];
  }

  // The types the node inside a rule can have, none when it holds text only, or null when it holds nodes of several types.
  private wrapped(rule: Rule): string[] | null {
    const inner = unwrap(rule);
    const parts = () => (inner.members ?? []).map((member) => this.wrapped(member));
    switch (inner.type) {
      case 'SYMBOL':
        return this.isHidden(inner.name!) ? this.hiddenWrapped(inner.name!) : [inner.name!];
      case 'ALIAS':
        return inner.named ? [inner.value as string] : [];
      case 'CHOICE': {
        const known = parts().filter((part) => part !== null);
        return known.length > 0 ? [...new Set(known.flat())] : null;
      }
      case 'SEQ': {
        const nodes = parts().filter((part) => part?.length !== 0);
        if (nodes.length > 1) return oneType(nodes);
        return nodes.length === 0 ? [] : nodes[0]!;
      }
      case 'REPEAT':
      case 'REPEAT1':
        return oneType([this.wrapped(inner.content!)]);
      default:
        return [];
    }
  }

  private hiddenWrapped(name: string): string[] | null {
    const known = this.wraps.get(name);
    if (known !== undefined) return known;
    this.wraps.set(name, null);
    const rule = this.rules.get(name);
    const found = rule ? this.wrapped(rule) : [];
    this.wraps.set(name, found);
    return found;
  }

  // The patterns of a type that read a plain name.
  private namePatterns(type: string): RegExp[] {
    const known = this.patterns.get(type);
    if (known) return known;
    const found = this.bodies(type)
      .filter((body) => this.isLeaf(body))
      .map((body) => body && this.pattern(body))
      .filter((pattern) => pattern?.test('ab')) as RegExp[];
    this.patterns.set(type, found);
    return found;
  }

  // A pattern that also takes a plus reads nearly anything, so it says nothing about names.
  private readsNames(type: string): boolean {
    const patterns = this.namePatterns(type);
    return patterns.length > 0 && !patterns.some((pattern) => pattern.test('a+b'));
  }

  /** True when every way to write a name of this type takes the sign inside it. */
  takes(type: string, sign: string): boolean {
    return (
      this.readsNames(type) && this.namePatterns(type).every((pattern) => pattern.test(`a${sign}b`))
    );
  }

  private pattern(rule: Rule): RegExp | null {
    this.sources.clear();
    return compile(this.source(rule));
  }

  // The regular expression of a rule, or null when a part of it is a node, a token of the scanner or the rule itself.
  private source(rule: Rule): string | null {
    const inner = unwrap(rule);
    const parts = () => (inner.members ?? []).map((member) => this.source(member));
    switch (inner.type) {
      case 'BLANK':
        return '';
      case 'STRING':
        return String(inner.value).replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
      case 'PATTERN':
        return `(?:${String(inner.value).replace(/^\(\?i\)/, '')})`;
      case 'SYMBOL':
        return this.isHidden(inner.name!) ? this.hiddenSource(inner.name!) : null;
      case 'SEQ': {
        const all = parts();
        return all.includes(null) ? null : all.join('');
      }
      case 'CHOICE': {
        const known = parts().filter((part) => part !== null);
        return known.length > 0 ? `(?:${known.join('|')})` : null;
      }
      case 'ALIAS':
        return null;
    }
    const content = inner.content ? this.source(inner.content) : null;
    if (content === null || isToken(inner)) return content;
    return `(?:${content})${inner.type === 'REPEAT' ? '*' : '+'}`;
  }

  private hiddenSource(name: string): string | null {
    const known = this.sources.get(name);
    if (known !== undefined) return known;
    this.sources.set(name, null);
    const rule = this.rules.get(name);
    const found = rule ? this.source(rule) : null;
    if (found && found.length <= MAX_SOURCE) this.sources.set(name, found);
    return this.sources.get(name)!;
  }

  /** Every string and pattern that spells one word, and the keywords of the scanner. keywords are the types captured so. */
  words(keywords: ReadonlySet<string>): string[] {
    const out: string[] = [];
    const visit = (rule: Rule | undefined): void => {
      if (!rule) return;
      if (rule.type === 'STRING') out.push(String(rule.value));
      else if (rule.type === 'PATTERN') out.push(...patternWords(rule));
      else if (rule.type === 'SYMBOL') out.push(...this.scannerWords(rule.name!, keywords));
      else if (rule.type === 'ALIAS') {
        const content = unwrap(rule.content!);
        const value = rule.value as string;
        const found = out.length;
        const named = content.type === 'SYMBOL' ? this.rules.get(content.name!) : content;
        if (!named && (!rule.named || isKeyword(value, keywords))) out.push(value);
        else visit(named && isPlain(insideToken(named)) ? named : content);
        // A pattern such as #[ \t]*include spells no word, but it reads the one the alias shows.
        if (!rule.named && out.length === found && this.reads(content, value)) out.push(value);
      } else if (isToken(rule)) {
        // The parts of a token are pieces, but each choice of one can be a whole word.
        const inner = insideToken(rule);
        if (inner.type === 'CHOICE')
          for (const content of inner.members ?? []) visit({ type: 'TOKEN', content });
        else if (isPlain(inner)) visit(inner);
      } else {
        for (const member of rule.members ?? []) visit(member);
        visit(rule.content);
      }
    };
    for (const rule of this.rules.values()) visit(rule);
    return out;
  }

  // True when a rule spells this text and not any other word in its place, as [a-z]+ does.
  private reads(rule: Rule, text: string): boolean {
    const pattern = this.pattern(rule);
    const other = text.replace(/\p{ID_Continue}.*\p{ID_Continue}/su, 'ab');
    return !!pattern?.test(text) && !pattern.test(other);
  }

  // The word of a token only the scanner reads: throws from _throws_keyword, or else when the query says it is a keyword.
  private scannerWords(name: string, keywords: ReadonlySet<string>): string[] {
    if (this.rules.has(name)) return [];
    const word = /^_?([a-z]+)_keyword$/.exec(name)?.[1];
    if (word) return [word];
    return isKeyword(name, keywords) ? [name] : [];
  }
}

// The one type all the parts of a rule have, or null.
function oneType(parts: (string[] | null)[]): string[] | null {
  const types = [...new Set(parts.flatMap((part) => part ?? [null]))];
  return types.length > 1 || types[0] === null ? null : (types as string[]);
}

// A longer name, such as string_fragment, tells what a token is and not how it is spelled.
const isKeyword = (type: string, keywords: ReadonlySet<string>) =>
  keywords.has(type) && /^\p{L}+$/u.test(type);

const isPlain = (rule: Rule) => rule.type === 'STRING' || rule.type === 'PATTERN';

function insideToken(rule: Rule): Rule {
  let inner = unwrap(rule);
  while (isToken(inner) && inner.content) inner = unwrap(inner.content);
  return inner;
}

// The words a pattern spells, one or a choice of them as in true|false.
function patternWords(rule: Rule): string[] {
  const value = String(rule.value);
  const inline = value.startsWith('(?i)');
  const flags = inline ? 'i' : (rule.flags ?? '');
  const words = (inline ? value.slice(4) : value).split('|').map((part) => spelled(part, flags));
  return words.includes(null) ? [] : (words as string[]);
}

// The word of one pattern, with the signs around it and the dash inside it.
function spelled(pattern: string, flags: string): string | null {
  const parts = pattern
    .split(/([@#!:%~&=,;-]+)/)
    .map((part, k) =>
      k % 2 === 1 || part === '' ? part : (patternWord(part, flags)?.text ?? null),
    );
  return parts.includes(null) ? null : parts.join('');
}

function compile(source: string | null): RegExp | null {
  if (source === null) return null;
  // The u flag reads \p{L} but refuses an escape that is not needed, such as \_.
  for (const flags of ['iu', 'i']) {
    try {
      const pattern = new RegExp(`^(?:${source})$`, flags);
      // One that is too large throws only when it first runs.
      pattern.test('');
      return pattern;
    } catch {}
  }
  return null;
}

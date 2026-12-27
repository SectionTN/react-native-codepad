export type GrammarEntry = {
  name: string;
  src: string;
  symbol?: string;
  /** Words the indents query marks as continuing a block though they open a declaration. */
  notTriggers?: string[];
  /** Node types the highlights query captures like a name though nobody wants them suggested. */
  notNames?: string[];
  /** Why nobody does. */
  notNamesReason?: string;
  /** Words to suggest that neither the grammar nor the highlights query gives. */
  words?: string[];
  /** Why they do not give them. */
  wordsReason?: string;
  /** Words of the grammar or the query that nobody wants suggested. */
  notWords?: string[];
  /** Why nobody does. */
  notWordsReason?: string;
  /** The characters a word takes besides letters, digits and _, for a grammar whose patterns do not tell. */
  signs?: string;
  /** Why the patterns do not tell. */
  signsReason?: string;
  /** The words that can follow a member access, by its token, as class behind the dot of Java. None by default. */
  after?: Record<string, string[]>;
  /** Node types that hold prose, such as the text between two tags, where no word of the language belongs. */
  text?: string[];
};
export type LanguageEntry = {
  id: string;
  repo: string;
  rev: string;
  grammars: GrammarEntry[];
  extraPaths?: string[];
  /** SPDX id of the grammar's license when it is not MIT. */
  license?: string;
};

export function pascal(id: string): string {
  return id
    .split(/[^a-z0-9]+/i)
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join('');
}

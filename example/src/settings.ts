import type { CompletionDisplay, Suggestions } from 'react-native-codepad';

export type Settings = {
  softWrap: boolean;
  lineNumbers: boolean;
  activeLine: boolean;
  matchBrackets: boolean;
  autoClose: boolean;
  highlight: boolean;
  jetBrainsMono: boolean;
  readOnly: boolean;
  decorations: boolean;
  /** How the editor lists words while you type. */
  list: 'off' | Exclude<CompletionDisplay, 'none'>;
  /** What the keyboard offers. */
  suggestions: Suggestions;
  fontSize: number;
};

export const DEFAULT_SETTINGS: Settings = {
  softWrap: false,
  lineNumbers: true,
  activeLine: true,
  matchBrackets: true,
  autoClose: true,
  highlight: true,
  jetBrainsMono: false,
  readOnly: false,
  decorations: false,
  list: 'auto',
  suggestions: 'off',
  fontSize: 14,
};

import { availableLanguages } from './web/loader';

export { githubDark } from './themes/githubDark';
export { githubLight } from './themes/githubLight';
export { oneDark } from './themes/oneDark';
export type {
  CaretDirection,
  ChangeEvent,
  ChangeOrigin,
  CodeEditorProps,
  CodeEditorRef,
  Completion,
  CompletionAnswer,
  CompletionDisplay,
  CompletionKind,
  CompletionLabels,
  CompletionOptions,
  CompletionProvider,
  CompletionRequest,
  CompletionsEvent,
  ContentInsets,
  ContentSizeEvent,
  Decoration,
  GapLayoutEvent,
  PopupColors,
  Position,
  Range,
  Rect,
  ScrollEvent,
  SearchHit,
  SearchQuery,
  Selection,
  SelectionChangeEvent,
  SnippetEvent,
  Suggestions,
  Theme,
  TokenStyle,
} from './types';
export { CodeEditor } from './web/CodeEditor';
export { configureWeb } from './web/configure';

// The languages the web command found in the app, once languages.json loaded.
export const Codepad: { availableLanguages(): string[] } = { availableLanguages };

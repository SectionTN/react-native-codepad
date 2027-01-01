import { describe, expect, it } from '@jest/globals';
import type { CompletionRequest } from 'react-native-codepad';
import { provideCompletions } from '../completions';

const ask = (textBefore: string, more: Partial<CompletionRequest> = {}) =>
  provideCompletions({
    language: 'typescript',
    inside: 'code',
    textBefore,
    ...more,
  } as CompletionRequest)?.map((item) => item.label);

describe('provideCompletions', () => {
  it('lists the members of a name it knows behind its dot, and nothing behind any other', () => {
    expect(ask('  await job.')).toEqual(['id', 'run', 'status']);
    expect(ask('  await job.st')).toEqual(['id', 'run', 'status']);
    expect(ask('toString.')).toBeUndefined();
    for (const before of ['load().', 'load().fo', 'a[0].fo', 'job?.fo'])
      expect(ask(before)).toBeUndefined();
  });

  it('lists the snippets in code of its languages only', () => {
    expect(ask('  fo')).toContain('for');
    expect(ask('  fo', { inside: 'comment' })).toBeUndefined();
    expect(ask('  fo', { language: 'python' })).toBeUndefined();
  });
});

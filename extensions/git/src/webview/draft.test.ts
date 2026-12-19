import { describe, expect, it } from 'vitest';
import { draftOf, remainingMessage, restoreDraft } from './draft';

const repo = { head: 'a1', commitTemplate: 'template' };

describe('commit draft', () => {
  it('returns with the window, but never amends another commit', () => {
    const typed = { message: 'fix: half done', amend: true, author: 'A <a@b.c>' };
    const draft = draftOf(repo, typed)!;
    expect(restoreDraft(repo, draft)).toEqual(typed);
    expect(restoreDraft({ ...repo, head: 'b2' }, draft)).toEqual({ ...typed, amend: false });
  });

  it('keeps text typed while a commit ran', () => {
    expect(remainingMessage('first\n\nsecond', 'first', '')).toBe('second');
    expect(remainingMessage('rewritten', 'first', '')).toBe('rewritten');
    expect(remainingMessage('first', 'first', 'template')).toBe('template');
  });
});

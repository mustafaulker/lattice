import type { GitCommitDraft, GitRepoState } from '@lattice/protocol';

type DraftRepo = Pick<GitRepoState, 'head' | 'commitTemplate'>;
type CommitText = Pick<GitCommitDraft, 'message' | 'amend' | 'author'>;

/** The message without an untouched template, which is neither a message nor a reason to amend one. */
export function typedMessage(state: { message: string; repo: DraftRepo | null }): string {
  return state.message.trim() === (state.repo?.commitTemplate ?? '').trim() ? '' : state.message;
}

/** What the host should keep, or null when nothing was entered. */
export function draftOf(repo: DraftRepo, { message, amend, author }: CommitText): GitCommitDraft | null {
  const typed = message.trim() !== (repo.commitTemplate ?? '').trim() && message.trim() !== '';
  if (!typed && !amend && !author.trim()) return null;
  return { message: typed ? message : '', amend, author, head: repo.head };
}

/** Commit fields when a repository opens. Amend only returns while its commit is still the last one. */
export function restoreDraft(repo: DraftRepo | null, draft: GitCommitDraft | undefined): CommitText {
  return {
    message: draft?.message || (repo?.commitTemplate ?? ''),
    amend: Boolean(draft?.amend && repo && draft.head === repo.head),
    author: draft?.author ?? '',
  };
}

/** The message box after a commit: text typed while the commit ran stays. */
export function remainingMessage(current: string, committed: string, template: string): string {
  const sent = committed.trimEnd();
  const rest = current.startsWith(sent) ? current.slice(sent.length) : null;
  // Only text after the committed part is new; a changed word means a rewritten message.
  const kept = rest !== null && /^(\s|$)/.test(rest) ? rest.trimStart() : current;
  return kept.trim() ? kept : template;
}

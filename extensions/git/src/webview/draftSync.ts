import { GIT_METHODS } from '@lattice/protocol';
import { bridge } from '@lattice/ui/core';
import { draftOf } from './draft';
import { useGit } from './store';

const SAVE_DELAY = 300;

/** Keeps the unfinished commit with the host, which still has it after the window closed. */
export function syncDraft(): () => void {
  let timer = 0;
  const save = (state: ReturnType<typeof useGit.getState>) => {
    window.clearTimeout(timer);
    timer = 0;
    if (!state.repo) return;
    void bridge.request(GIT_METHODS.saveDraft, { root: state.repo.root, draft: draftOf(state.repo, state) });
  };
  const flush = () => {
    if (timer) save(useGit.getState());
  };
  const unsubscribe = useGit.subscribe((state, previous) => {
    if (state.repo?.root !== previous.repo?.root) {
      // The new repository brings its own text; store what is pending for the old one.
      if (timer) save(previous);
      return;
    }
    if (
      state.message === previous.message &&
      state.amend === previous.amend &&
      state.author === previous.author
    ) {
      return;
    }
    window.clearTimeout(timer);
    timer = window.setTimeout(flush, SAVE_DELAY);
  });
  // Closing the tab takes the focus first.
  window.addEventListener('blur', flush);
  return () => {
    flush();
    unsubscribe();
    window.removeEventListener('blur', flush);
  };
}

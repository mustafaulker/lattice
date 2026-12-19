import { useMemo, type ReactNode } from 'react';
import type { FileDiff } from '@lattice/protocol';
import { Checkbox, EmptyState, Icon, Loading, useNarrowPanel, usePersistentState } from '@lattice/ui/core';
import { DiffBody } from './DiffBody';
import { fileName, dirPrefix, statusFromDiff } from './format';

export function DiffView({
  diff,
  loading,
  error,
  selectedHunks,
  onToggleHunk,
  onToggleAll,
  interactive,
  actions,
  leading,
  scopeLabel,
  selectedLines,
  onToggleLine,
  onOpenFile,
  openFileTitle,
  onCopy,
}: {
  diff: FileDiff | null;
  loading?: boolean;
  error?: string | null;
  selectedHunks?: string[];
  onToggleHunk?: (id: string) => void;
  onToggleAll?: (checked: boolean) => void;
  interactive?: boolean;
  actions?: ReactNode;
  leading?: ReactNode;
  scopeLabel?: string;
  selectedLines?: Record<string, number[]>;
  onToggleLine?: (hunkId: string, index: number) => void;
  /** Opens the file in the editor's own file viewer (worktree file first, revision as fallback). */
  onOpenFile?: () => void;
  openFileTitle?: string;
  /** Copies text out of the diff; the menu only appears when it is given. */
  onCopy?: (text: string) => void;
}) {
  const stats = useMemo(() => countStats(diff), [diff]);
  const [mode, setMode] = usePersistentState<'unified' | 'split'>('lattice.git.diffMode', 'unified');
  const [wrap, setWrap] = usePersistentState<boolean>('lattice.git.diffWrap', false);
  const { ref: paneRef, narrow } = useNarrowPanel(720);

  if (loading) {
    return (
      <div className="git-diff">
        <Loading label="Loading diff…" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="git-diff">
        <EmptyState icon="error" title="Could not load the diff" hint={error} />
      </div>
    );
  }

  if (!diff) {
    return (
      <div className="git-diff">
        <EmptyState
          icon="file-diff"
          title="No file selected"
          hint="Select a changed file to review its diff."
        />
      </div>
    );
  }

  const allSelected = !!diff.hunks.length && diff.hunks.every((hunk) => selectedHunks?.includes(hunk.id));

  return (
    <div className="git-diff" ref={paneRef}>
      <div className="git-diff-head">
        {leading}
        {leading && <span className="git-diff-head-sep" />}
        <span className={`git-file-status ${diff.status}`}>{statusFromDiff(diff.status)}</span>
        <span className="git-diff-path" title={diff.path}>
          <span className="git-diff-dir">{dirPrefix(diff.path)}</span>
          {fileName(diff.path)}
        </span>
        {!narrow && (
          <span className="git-diff-scope">
            {scopeLabel ?? (diff.isNew ? 'new file' : diff.isDeleted ? 'deleted' : 'modified')}
          </span>
        )}
        {!narrow && (
          <span className="git-diff-stats">
            <span className="add">+{stats.additions}</span>
            <span className="del">−{stats.deletions}</span>
          </span>
        )}
        <span className="grow" />
        {/* Side by side, each pane scrolls on its own; wrapping there would let
            the two sides drift apart. */}
        {mode === 'unified' && (
          <button
            type="button"
            className="lat-btn"
            title={wrap ? 'Clip long lines and scroll sideways' : 'Wrap long lines instead of scrolling'}
            onClick={() => setWrap(!wrap)}
          >
            <Icon name="wrap" size={12} /> {narrow ? '' : wrap ? 'No wrap' : 'Wrap'}
          </button>
        )}
        {onOpenFile && (
          <button
            type="button"
            className="lat-btn"
            title={openFileTitle ?? 'Open the file in the editor'}
            onClick={onOpenFile}
          >
            <Icon name="file" size={12} /> {narrow ? '' : 'Open file'}
          </button>
        )}
        <button
          type="button"
          className="lat-btn"
          title={mode === 'unified' ? 'Show side-by-side' : 'Show unified diff'}
          onClick={() => setMode((current) => (current === 'unified' ? 'split' : 'unified'))}
        >
          {narrow ? <Icon name="columns" size={12} /> : mode === 'unified' ? 'Split' : 'Unified'}
        </button>
        {actions}
      </div>

      {diff.binary ? (
        <EmptyState
          icon="file"
          title="Binary file"
          hint="Binary changes cannot be displayed in the text diff."
        />
      ) : diff.hunks.length === 0 ? (
        <EmptyState
          icon="file"
          title={diff.modeOnly ? 'File mode changed' : 'No textual changes'}
          hint={
            diff.modeOnly ? 'Only file permissions changed.' : 'This file has no line changes to display.'
          }
        />
      ) : (
        <>
          {interactive && diff.hunks.length > 0 && (
            <div className="git-diff-selectall">
              <Checkbox
                checked={allSelected}
                onChange={(value) => onToggleAll?.(value)}
                label="Select all hunks"
              />
              <span>{allSelected ? 'All hunks selected' : 'Select hunks to apply'}</span>
              <span className="lat-faint">
                {diff.hunks.filter((hunk) => selectedHunks?.includes(hunk.id)).length} / {diff.hunks.length}
              </span>
            </div>
          )}
          <DiffBody
            diff={diff}
            mode={mode}
            wrap={wrap}
            interactive={interactive}
            selectedHunks={selectedHunks}
            selectedLines={selectedLines}
            onToggleHunk={onToggleHunk}
            onToggleLine={onToggleLine}
            onCopy={onCopy}
          />
        </>
      )}
    </div>
  );
}

function countStats(diff: FileDiff | null): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const hunk of diff?.hunks ?? []) {
    for (const line of hunk.lines) {
      if (line.kind === 'add') additions++;
      else if (line.kind === 'del') deletions++;
    }
  }
  return { additions, deletions };
}

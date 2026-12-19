import { useCallback, useEffect, useRef, useState } from 'react';
import type { FileDiff, GitCommitFile, GitCompareResult } from '@lattice/protocol';
import { GIT_METHODS } from '@lattice/protocol';
import { EmptyState, Icon, IconButton, Loading } from '@lattice/ui/core';
import { bridge, errorDetail } from '@lattice/ui/core';
import { useRowList } from './rowList';
import { useGit, type GitTab } from './store';
import { DiffView } from './DiffView';
import { sameDiff } from './diffSelection';
import { dirPrefix, fileName, statusFromDiff } from './format';

type CompareTab = Extract<GitTab, { kind: 'compare' }>;

export function CompareView({ tab }: { tab: CompareTab }) {
  const [result, setResult] = useState<GitCompareResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<GitCommitFile | null>(null);
  const [diff, setDiff] = useState<FileDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);

  const list = useRowList();
  const compareSeq = useRef(0);
  const diffSeq = useRef(0);

  const selectFile = useCallback(
    async (file: GitCommitFile, reload = false) => {
      const requestId = ++diffSeq.current;
      setSelected(file);
      if (!reload) {
        setDiffLoading(true);
        setDiffError(null);
        setDiff(null);
      }
      try {
        const value = await bridge.request<FileDiff | null>(GIT_METHODS.fileDiff, {
          path: file.path,
          origPath: file.origPath,
          scope: 'compare',
          base: tab.base,
          head: tab.head,
          workingTree: tab.workingTree,
        });
        if (requestId !== diffSeq.current) return;
        setDiff((current) => (sameDiff(current, value) ? current : value));
        setDiffError(null);
        setDiffLoading(false);
      } catch (reason) {
        if (requestId !== diffSeq.current) return;
        setDiffError(errorDetail(reason) ?? String(reason));
        setDiffLoading(false);
      }
    },
    [tab.base, tab.head, tab.workingTree],
  );

  useEffect(() => {
    const requestId = ++compareSeq.current;
    diffSeq.current += 1;
    setLoading(true);
    setError(null);
    setSelected(null);
    setDiff(null);
    setDiffError(null);
    setDiffLoading(false);
    bridge
      .request<GitCompareResult>(GIT_METHODS.compare, {
        base: tab.base,
        head: tab.head,
        workingTree: tab.workingTree,
      })
      .then((value) => {
        if (requestId !== compareSeq.current) return;
        setResult(value);
        setLoading(false);
        if (value.files.length > 0) void selectFile(value.files[0]!);
      })
      .catch((reason) => {
        if (requestId !== compareSeq.current) return;
        setError(errorDetail(reason) ?? String(reason));
        setLoading(false);
      });
    return () => {
      compareSeq.current += 1;
      diffSeq.current += 1;
    };
  }, [tab.base, tab.head, tab.workingTree, selectFile]);

  const rightLabel = tab.workingTree ? 'working tree' : (tab.head ?? 'HEAD');
  const reload = async () => {
    const requestId = ++compareSeq.current;
    try {
      const value = await bridge.request<GitCompareResult>(GIT_METHODS.compare, {
        base: tab.base,
        head: tab.head,
        workingTree: tab.workingTree,
      });
      if (requestId !== compareSeq.current) return;
      setResult(value);
      setError(null);
      const current =
        selected &&
        value.files.find((file) => file.path === selected.path && file.origPath === selected.origPath);
      if (current) {
        void selectFile(current, !diffLoading);
      } else if (value.files.length > 0) {
        void selectFile(value.files[0]!);
      } else {
        diffSeq.current += 1;
        setSelected(null);
        setDiff(null);
        setDiffError(null);
        setDiffLoading(false);
      }
    } catch (reason) {
      if (requestId !== compareSeq.current) return;
      setError(errorDetail(reason) ?? String(reason));
    }
  };

  // Follow the working tree and branches that move while the comparison is open.
  const version = useGit((state) => comparedVersion(state, tab));
  const loadedVersion = useRef(version);
  useEffect(() => {
    if (loadedVersion.current === version) return;
    loadedVersion.current = version;
    void reload();
    // oxlint-disable-next-line react/exhaustive-deps -- reload is new on every render
  }, [version]);

  if (loading) {
    return (
      <div className="git-compare">
        <Loading label="Comparing branches…" />
      </div>
    );
  }
  if (error) {
    return (
      <div className="git-compare">
        <EmptyState icon="error" title="Could not compare" hint={error} />
      </div>
    );
  }

  const files = result?.files ?? [];
  return (
    <div className="git-compare">
      <aside className="git-compare-list">
        <div className="git-compare-head">
          <Icon name="columns" size={13} />
          <span className="git-compare-title" title={`${tab.base} ↔ ${rightLabel}`}>
            {tab.base} <span className="lat-faint">↔</span> {rightLabel}
          </span>
          <span className="grow" />
          <span className="git-count">{files.length}</span>
          <IconButton icon="refresh" label="Refresh comparison" onClick={() => void reload()} />
        </div>
        {files.length === 0 ? (
          <EmptyState
            icon="success"
            title="No differences"
            hint={`${tab.base} and ${rightLabel} have the same content.`}
          />
        ) : (
          <div className="git-compare-files" {...list}>
            {files.map((file) => (
              <div
                key={`${file.path}:${file.origPath ?? ''}`}
                data-row={file.path}
                tabIndex={selected?.path === file.path ? 0 : -1}
                className={`git-compare-row ${selected?.path === file.path ? 'selected' : ''}`}
                onClick={() => void selectFile(file)}
                title={file.origPath ? `${file.origPath} → ${file.path}` : file.path}
              >
                <span className={`git-file-status ${file.status}`}>{statusFromDiff(file.status)}</span>
                <span className="path">
                  <span className="dir">{dirPrefix(file.path)}</span>
                  {fileName(file.path)}
                </span>
                <span className="stat">
                  {file.additions !== null && <span className="add">+{file.additions}</span>}
                  {file.deletions !== null && <span className="del">−{file.deletions}</span>}
                </span>
              </div>
            ))}
          </div>
        )}
      </aside>
      <div className="git-compare-diff">
        <DiffView
          diff={diff}
          loading={diffLoading}
          error={diffError}
          leading={selected ? <span className="git-compare-file">{selected.path}</span> : undefined}
          onOpenFile={
            selected
              ? () =>
                  void useGit
                    .getState()
                    // Open the right-hand side: the working tree or the head revision.
                    .openInEditor(selected.path, tab.workingTree ? undefined : (tab.head ?? 'HEAD'))
              : undefined
          }
          onCopy={(text) => void useGit.getState().copy(text)}
        />
      </div>
    </div>
  );
}

/** Changes whenever the compared content may have changed. */
function comparedVersion(state: ReturnType<typeof useGit.getState>, tab: CompareTab): string {
  const shaOf = (name = 'HEAD') =>
    state.repo?.refs.find((ref) => ref.name === name)?.sha ?? state.repo?.head ?? '';
  return `${shaOf(tab.base)} ${tab.workingTree ? state.revision : shaOf(tab.head)}`;
}

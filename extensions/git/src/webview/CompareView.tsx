import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import type { FileDiff, GitCommitFile, GitCompareResult, GitRepoState } from '@lattice/protocol';
import { GIT_METHODS } from '@lattice/protocol';
import {
  Button,
  EmptyState,
  Icon,
  IconButton,
  Loading,
  type IconName,
  type MenuEntry,
} from '@lattice/ui/core';
import { bridge, errorDetail } from '@lattice/ui/core';
import { useMenu, useRowList } from './rowList';
import { useGit, type CompareParams, type CompareReview, type GitTab } from './store';
import { DiffView } from './DiffView';
import { sameDiff } from './diffSelection';
import { dirPrefix, fileName, shortSha, statusFromDiff } from './format';

type CompareTab = Extract<GitTab, { kind: 'compare' }>;

export function CompareView({ tab }: { tab: CompareTab }) {
  const { base, head, workingTree, reverse, mergeBase } = tab;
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
  /** The comparison on screen; its tab shown again keeps it, moved sides reload it below. */
  const readKey = useRef<string | null>(null);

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
          base,
          head,
          workingTree,
          reverse,
          mergeBase,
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
    [base, head, workingTree, reverse, mergeBase],
  );

  useEffect(() => {
    const key = JSON.stringify([base, head, workingTree, reverse, mergeBase]);
    if (readKey.current === key) return;
    // A newer run drops the answers still on their way; hiding the tab does not.
    const requestId = ++compareSeq.current;
    diffSeq.current += 1;
    setLoading(true);
    setError(null);
    setSelected(null);
    setDiff(null);
    setDiffError(null);
    setDiffLoading(false);
    bridge
      .request<GitCompareResult>(GIT_METHODS.compare, { base, head, workingTree, reverse, mergeBase })
      .then((value) => {
        if (requestId !== compareSeq.current) return;
        readKey.current = key;
        setResult(value);
        setLoading(false);
        if (value.files.length > 0) void selectFile(value.files[0]!);
      })
      .catch((reason) => {
        if (requestId !== compareSeq.current) return;
        setError(errorDetail(reason) ?? String(reason));
        setLoading(false);
      });
  }, [base, head, workingTree, reverse, mergeBase, selectFile]);

  const [left, right] = sides(tab);
  const leftLabel = left ?? 'working tree';
  const rightLabel = right ?? 'working tree';
  const reload = async () => {
    const requestId = ++compareSeq.current;
    try {
      const value = await bridge.request<GitCompareResult>(GIT_METHODS.compare, {
        base,
        head,
        workingTree,
        reverse,
        mergeBase,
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

  const files = result?.files ?? [];
  let body;
  if (loading) {
    body = <Loading label="Comparing…" />;
  } else if (error) {
    body = <EmptyState icon="error" title="Could not compare" hint={error} />;
  } else if (files.length === 0) {
    body = (
      <EmptyState
        icon="success"
        title="No differences"
        hint={
          tab.mergeBase
            ? `${rightLabel} changed nothing since it split from ${leftLabel}.`
            : `${leftLabel} and ${rightLabel} have the same content.`
        }
      />
    );
  } else {
    body = (
      <>
        <aside className="git-compare-list">
          <div className="git-compare-files" {...list}>
            {files.map((file) => (
              <div
                key={`${file.path}:${file.origPath ?? ''}`}
                data-row={file.path}
                tabIndex={selected?.path === file.path ? 0 : -1}
                className={`git-compare-row ${selected?.path === file.path ? 'selected' : ''}`}
                onClick={() => {
                  // The file on screen stays; a changed one reloads with the comparison.
                  if (file.path === selected?.path && file.origPath === selected.origPath && diff) return;
                  void selectFile(file);
                }}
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
        </aside>
        <div className="git-compare-diff">
          <DiffView
            diff={diff}
            loading={diffLoading}
            error={diffError}
            onOpenFile={
              selected
                ? () =>
                    // Open the right-hand side: a revision, or the file itself for the working tree.
                    void useGit.getState().openInEditor(selected.path, right ?? undefined)
                : undefined
            }
            onCopy={(text) => void useGit.getState().copy(text)}
          />
        </div>
      </>
    );
  }

  return (
    <div className="git-compare">
      {tab.review && <ReviewBanner review={tab.review} />}
      <CompareBar tab={tab} count={loading || error ? null : files.length} onRefresh={() => void reload()} />
      <div className="git-compare-body">{body}</div>
    </div>
  );
}

/** The two sides, their order, and how they are compared. */
function CompareBar({
  tab,
  count,
  onRefresh,
}: {
  tab: CompareTab;
  count: number | null;
  onRefresh: () => void;
}) {
  const repo = useGit((state) => state.repo);
  const { menu, openMenu } = useMenu();
  const [left, right] = sides(tab);
  const update = (params: CompareParams) => useGit.getState().updateCompare(tab.id, params);
  const show = (nextLeft: string | null, nextRight: string | null) =>
    update(fromSides(nextLeft, nextRight, Boolean(tab.mergeBase)));
  const pickSide = (event: MouseEvent<HTMLButtonElement>, side: 'left' | 'right') => {
    const current = side === 'left' ? left : right;
    const other = side === 'left' ? right : left;
    const pick = (value: string | null) => (side === 'left' ? show(value, right) : show(left, value));
    if (repo) openMenu(event, sideEntries(repo, current, other !== null, pick));
  };
  const refs = left !== null && right !== null;

  return (
    <div className="git-compare-bar">
      <Icon name="columns" size={13} className="lat-faint" />
      <SideButton
        value={left}
        branch={tab.review?.targetBranch}
        label="Left side"
        onClick={(event) => pickSide(event, 'left')}
      />
      <IconButton
        icon="swap"
        label="Swap the sides: additions become deletions"
        onClick={() => show(right, left)}
      />
      <SideButton
        value={right}
        branch={tab.review?.sourceBranch}
        label="Right side"
        onClick={(event) => pickSide(event, 'right')}
      />
      <div className="lat-segmented" role="group" aria-label="What to compare">
        <button
          type="button"
          className={tab.mergeBase ? '' : 'on'}
          aria-pressed={!tab.mergeBase}
          title="Every difference between the two sides"
          onClick={() => update({ ...tab, mergeBase: false })}
        >
          All differences
        </button>
        <button
          type="button"
          className={tab.mergeBase ? 'on' : ''}
          aria-pressed={Boolean(tab.mergeBase)}
          disabled={!refs}
          title={
            refs
              ? 'Only what the right side changed since it split from the left, as a merge request shows it'
              : 'Needs a branch, tag or commit on both sides'
          }
          onClick={() => update({ ...tab, mergeBase: true })}
        >
          Since split
        </button>
      </div>
      <span className="grow" />
      {count !== null && <span className="git-count">{count === 1 ? '1 file' : `${count} files`}</span>}
      <IconButton icon="refresh" label="Refresh comparison" onClick={onRefresh} />
      {menu}
    </div>
  );
}

/** The merge request whose changes are below, as its own page heads them. */
function ReviewBanner({ review }: { review: CompareReview }) {
  const state = review.draft && review.state === 'open' ? 'draft' : review.state;
  return (
    <div className="git-review-banner">
      <span className={`git-review-state ${state}`}>
        <Icon name="git-pull-request" size={11} />
        {state}
      </span>
      <div className="git-review-heading">
        <div className="git-review-title">
          <span className="text">{review.title}</span>
          <span className="lat-faint">{review.label}</span>
        </div>
        <div className="git-review-line">
          {review.author} {review.state === 'merged' ? 'merged' : 'wants to merge'}{' '}
          <span className="git-ref-badge remote">{review.sourceBranch}</span> into{' '}
          <span className="git-ref-badge remote">{review.targetBranch}</span>
          <span className="lat-faint">
            {' '}
            · only its own changes, since it split from {review.targetBranch}
          </span>
        </div>
      </div>
      <Button
        icon="external"
        onClick={() => void bridge.request(GIT_METHODS.openUrl, { url: review.url }).catch(() => undefined)}
      >
        Open in Browser
      </Button>
    </div>
  );
}

function SideButton({
  value,
  branch,
  label,
  onClick,
}: {
  value: string | null;
  /** The branch a merge request's commit belongs to, which a bare hash does not say. */
  branch?: string;
  label: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const sha = value !== null && /^[0-9a-f]{40}$/i.test(value);
  const name =
    value === null ? 'Working tree' : sha ? `${branch ? `${branch} @ ` : ''}${shortSha(value)}` : value;
  return (
    <button
      type="button"
      className="lat-btn git-compare-side"
      title={`${label}: ${value ?? 'Working tree'}`}
      onClick={onClick}
    >
      <Icon name={value === null ? 'file-diff' : 'git-branch'} size={12} />
      <span className="name">{name}</span>
      <Icon name="chevron-down" size={10} />
    </button>
  );
}

/** Branches, tags and the working tree to put on one side. */
function sideEntries(
  repo: GitRepoState,
  current: string | null,
  workingTree: boolean,
  pick: (value: string | null) => void,
): MenuEntry[] {
  const entry = (name: string, icon: IconName): MenuEntry => ({
    label: name === current ? `● ${name}` : name,
    icon,
    onSelect: () => pick(name),
  });
  const byName = (kind: string) =>
    repo.refs
      .filter((ref) => ref.kind === kind && !ref.name.endsWith('/HEAD'))
      .sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent) || a.name.localeCompare(b.name));
  const remotes = byName('remote');
  const tags = byName('tag').reverse();
  return [
    ...byName('local').map((ref) => entry(ref.name, 'git-branch')),
    ...(remotes.length > 0
      ? [
          {
            label: 'Remote Branches',
            icon: 'globe',
            children: remotes.map((ref) => entry(ref.name, 'globe')),
          } as MenuEntry,
        ]
      : []),
    ...(tags.length > 0
      ? [{ label: 'Tags', icon: 'tag', children: tags.map((ref) => entry(ref.name, 'tag')) } as MenuEntry]
      : []),
    { separator: true },
    {
      label: current === null ? '● Working Tree' : 'Working Tree',
      icon: 'file-diff',
      // Both sides cannot be the working tree.
      disabled: !workingTree,
      onSelect: () => pick(null),
    },
    {
      label: 'Other Revision…',
      icon: 'git-commit',
      onSelect: () => void pickRevision(current, pick),
    },
  ];
}

async function pickRevision(current: string | null, pick: (value: string) => void): Promise<void> {
  const store = useGit.getState();
  const value = (await store.input('Commit, branch or tag to compare', current ?? ''))?.trim();
  if (!value) return;
  try {
    const sha = await bridge.request<string | null>(GIT_METHODS.resolveRevision, { ref: value });
    if (sha) pick(value);
    else store.toast('warning', `No commit matches “${value}”.`);
  } catch (error) {
    store.toast('error', 'Could not resolve the revision.', errorDetail(error));
  }
}

/** Left and right, with `null` for the working tree. */
function sides(tab: CompareParams): [string | null, string | null] {
  if (!tab.workingTree) return [tab.base, tab.head ?? 'HEAD'];
  return tab.reverse ? [null, tab.base] : [tab.base, null];
}

function fromSides(left: string | null, right: string | null, mergeBase: boolean): CompareParams {
  if (right === null) return { base: left ?? 'HEAD', workingTree: true };
  if (left === null) return { base: right, workingTree: true, reverse: true };
  return { base: left, head: right, mergeBase };
}

/** Changes whenever the compared content may have changed. */
function comparedVersion(state: ReturnType<typeof useGit.getState>, tab: CompareTab): string {
  // A side given by its hash never moves; other revisions follow HEAD.
  const shaOf = (name = 'HEAD') =>
    /^[0-9a-f]{40}$/i.test(name)
      ? name
      : (state.repo?.refs.find((ref) => ref.name === name)?.sha ?? state.repo?.head ?? '');
  return `${shaOf(tab.base)} ${tab.workingTree ? state.revision : shaOf(tab.head)}`;
}

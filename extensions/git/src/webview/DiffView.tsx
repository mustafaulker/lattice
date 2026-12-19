import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { DiffHunk, FileDiff } from '@lattice/protocol';
import {
  Checkbox,
  ContextMenu,
  EmptyState,
  Icon,
  Loading,
  useNarrowPanel,
  usePersistentState,
  type MenuEntry,
} from '@lattice/ui/core';
import { fileName, dirPrefix, statusFromDiff } from './format';
import { wordDiff, type DiffSegment } from './diffWords';
import {
  ensureLanguage,
  languageForPath,
  tokenizeFragment,
  tokenizeLines,
  type HighlightToken,
} from './highlight';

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
  const pairs = useMemo(() => computeWordPairs(diff), [diff]);
  const language = useMemo(() => (diff ? languageForPath(diff.path) : null), [diff]);
  const [tokens, setTokens] = useState<Map<string, HighlightToken[][]> | null>(null);

  useEffect(() => {
    let alive = true;
    setTokens(null);
    if (!diff || !language) return;
    const total = diff.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
    // Very large diffs stay plain so scrolling never waits on the tokenizer.
    if (total > 4000) return;
    void ensureLanguage(language).then((ready) => {
      if (!alive || !ready) return;
      const map = new Map<string, HighlightToken[][]>();
      for (const hunk of diff.hunks) {
        map.set(
          hunk.id,
          tokenizeLines(
            hunk.lines.map((line) => line.text),
            language,
          ),
        );
      }
      setTokens(map);
    });
    return () => {
      alive = false;
    };
  }, [diff, language]);
  const [mode, setMode] = usePersistentState<'unified' | 'split'>('lattice.git.diffMode', 'unified');
  const [cursor, setCursor] = useState<number | null>(null);
  /** Every line of every hunk, so the keyboard cursor can walk the whole diff. */
  const rows = useMemo(() => {
    const list: { hunkId: string; offset: number; text: string }[] = [];
    for (const hunk of diff?.hunks ?? []) {
      hunk.lines.forEach((line, offset) => list.push({ hunkId: hunk.id, offset, text: line.text }));
    }
    return list;
  }, [diff]);
  const [wrap, setWrap] = usePersistentState<boolean>('lattice.git.diffWrap', false);
  const [lineMenu, setLineMenu] = useState<{ x: number; y: number; text: string } | null>(null);
  const { ref: paneRef, narrow } = useNarrowPanel(720);
  // A reloaded diff invalidates the text the menu captured.
  useEffect(() => {
    setLineMenu(null);
    setCursor(null);
  }, [diff]);
  const bodyRef = useRef<HTMLDivElement>(null);
  const paneRefs = useRef<{ old: HTMLDivElement | null; new: HTMLDivElement | null }>({
    old: null,
    new: null,
  });
  const syncing = useRef(false);
  // The panes scroll vertically on their own; keep the two sides on the same row.
  const syncPanes = (side: 'old' | 'new') => () => {
    if (syncing.current) return;
    const from = paneRefs.current[side];
    const to = paneRefs.current[side === 'old' ? 'new' : 'old'];
    if (!from || !to) return;
    syncing.current = true;
    to.scrollTop = from.scrollTop;
    syncing.current = false;
  };
  const openLineMenu = onCopy
    ? (event: { clientX: number; clientY: number; preventDefault: () => void }, text: string) => {
        event.preventDefault();
        setLineMenu({ x: event.clientX, y: event.clientY, text });
      }
    : undefined;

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
          <div
            ref={bodyRef}
            className={`git-diff-body ${mode} ${wrap ? 'wrap' : ''}`}
            tabIndex={onCopy && mode === 'unified' ? 0 : undefined}
            role="group"
            aria-label="Diff, arrow keys move a line cursor, Enter copies it"
            onBlur={() => {
              if (!lineMenu) setCursor(null);
            }}
            onKeyDown={(event) => {
              // Keys pressed on a checkbox, button or link inside the body keep
              // their own meaning; only the body itself drives the cursor.
              if (event.target !== event.currentTarget) return;
              const focusRow = (next: number) => {
                setCursor(next);
                requestAnimationFrame(() => {
                  document
                    .querySelector(`[data-line-index="${next}"]`)
                    ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                });
              };
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                if (mode !== 'unified' || rows.length === 0) return;
                event.preventDefault();
                const step = event.key === 'ArrowDown' ? 1 : -1;
                const from = cursor ?? (step > 0 ? -1 : rows.length);
                focusRow(Math.min(rows.length - 1, Math.max(0, from + step)));
                return;
              }
              if (cursor === null || !onCopy) return;
              const line = rows[cursor];
              if (!line) return;
              if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
                event.preventDefault();
                onCopy(line.text);
                return;
              }
              if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                event.preventDefault();
                const node = document.querySelector(`[data-line-index="${cursor}"]`);
                const box = node?.getBoundingClientRect();
                setLineMenu({ x: box?.left ?? 0, y: box?.bottom ?? 0, text: line.text });
              }
            }}
          >
            {mode === 'split' ? (
              <div className="git-diff-split">
                {(['old', 'new'] as const).map((side) => (
                  <div
                    className={`git-diff-pane ${side}`}
                    key={side}
                    ref={(element) => {
                      paneRefs.current[side] = element;
                    }}
                    onScroll={syncPanes(side)}
                  >
                    {diff.hunks.map((hunk, hunkIndex) => (
                      <Fragment key={hunk.id}>
                        {side === 'old' ? (
                          <div className="git-hunk-head">
                            <span className="git-diff-sticky">
                              {interactive && (
                                <span className="git-hunk-check">
                                  <Checkbox
                                    checked={!!selectedHunks?.includes(hunk.id)}
                                    onChange={() => onToggleHunk?.(hunk.id)}
                                    label={`Select hunk ${hunkIndex + 1}`}
                                  />
                                </span>
                              )}
                              <span className="git-hunk-range">
                                @@ −{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@
                              </span>
                              {hunk.section && <span className="git-hunk-section">{hunk.section}</span>}
                            </span>
                          </div>
                        ) : (
                          <div className="git-hunk-head spacer" aria-hidden="true" />
                        )}
                        {buildSplitRows(hunk.lines).map((row, rowIndex) => (
                          <SplitCell
                            key={rowIndex}
                            hunkId={hunk.id}
                            cell={side === 'old' ? row.left : row.right}
                            side={side}
                            pairs={pairs}
                            language={language}
                            tokens={tokens?.get(hunk.id) ?? null}
                            onLineMenu={openLineMenu}
                          />
                        ))}
                      </Fragment>
                    ))}
                  </div>
                ))}
              </div>
            ) : (
              diff.hunks.map((hunk, hunkIndex) => (
                <div className="git-hunk" key={hunk.id}>
                  <div className="git-hunk-head">
                    <span className="git-diff-sticky">
                      {interactive && (
                        <span className="git-hunk-check">
                          <Checkbox
                            checked={!!selectedHunks?.includes(hunk.id)}
                            onChange={() => onToggleHunk?.(hunk.id)}
                            label={`Select hunk ${hunkIndex + 1}`}
                          />
                        </span>
                      )}
                      <span className="git-hunk-range">
                        @@ −{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@
                      </span>
                      {hunk.section && <span className="git-hunk-section">{hunk.section}</span>}
                    </span>
                  </div>
                  {renderHunkLines(
                    hunk,
                    pairs,
                    language,
                    tokens,
                    hunk.id,
                    selectedLines,
                    onToggleLine,
                    openLineMenu,
                    cursor,
                    rows.findIndex((row) => row.hunkId === hunk.id),
                  )}
                </div>
              ))
            )}
          </div>
        </>
      )}
      {lineMenu && onCopy && (
        <ContextMenu
          x={lineMenu.x}
          y={lineMenu.y}
          onClose={(reason) => {
            setLineMenu(null);
            // Only the keyboard hands focus back; a click elsewhere belongs to
            // whatever was clicked.
            if (reason === 'select' || reason === 'escape') bodyRef.current?.focus();
          }}
          entries={
            [
              { label: 'Copy Line', icon: 'copy', onSelect: () => onCopy(lineMenu.text) },
              { label: 'Copy File Path', icon: 'file', onSelect: () => onCopy(diff.path) },
            ] satisfies MenuEntry[]
          }
        />
      )}
    </div>
  );
}

function renderHunkLines(
  hunk: DiffHunk,
  pairs: Map<string, DiffSegment[]>,
  language: string | null,
  tokens: Map<string, HighlightToken[][]> | null,
  hunkId?: string,
  selectedLines?: Record<string, number[]>,
  onToggleLine?: (hunkId: string, index: number) => void,
  onLineMenu?: (
    event: { clientX: number; clientY: number; preventDefault: () => void },
    text: string,
  ) => void,
  cursor: number | null = null,
  rowStart = -1,
) {
  const chosen = new Set(selectedLines?.[hunkId ?? ''] ?? []);
  return hunk.lines.map((line, index) => {
    const lineTokens = tokens?.get(hunk.id)?.[index];
    const rowIndex = rowStart >= 0 ? rowStart + index : -1;
    if (line.kind === 'meta') {
      return (
        <div
          className={`git-diff-line meta ${rowIndex === cursor ? 'keyboard' : ''}`}
          key={index}
          data-line-index={rowIndex >= 0 ? rowIndex : undefined}
        >
          <span className="git-diff-sign">\</span>
          <span className="git-diff-code">
            <Code text={line.text} language={language} tokens={lineTokens} />
          </span>
        </div>
      );
    }
    const segments = pairs.get(`${hunk.id}:${index}`);
    return (
      <div
        className={`git-diff-line ${line.kind} ${onToggleLine ? 'selectable' : ''} ${
          rowIndex === cursor ? 'keyboard' : ''
        }`}
        key={index}
        data-line-index={rowIndex >= 0 ? rowIndex : undefined}
        onContextMenu={(event) => onLineMenu?.(event, line.text)}
      >
        {onToggleLine && line.kind !== 'context' && (
          <span className="git-line-check-cell">
            <button
              type="button"
              className={`git-line-check ${chosen.has(index) ? 'on' : ''}`}
              title="Include this line"
              aria-label="Include this line"
              aria-pressed={chosen.has(index)}
              onClick={() => onToggleLine(hunk.id, index)}
            />
          </span>
        )}
        {onToggleLine && line.kind === 'context' && <span className="git-line-check-cell" />}
        <span className="git-diff-old">{line.oldLine ?? ''}</span>
        <span className="git-diff-new">{line.newLine ?? ''}</span>
        <span className="git-diff-sign">{line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '}</span>
        <span className="git-diff-code">
          {segments ? (
            segments.map((segment, segmentIndex) =>
              segment.changed ? (
                <span key={segmentIndex} className={line.kind === 'add' ? 'word-add' : 'word-del'}>
                  <Code text={segment.text} language={language} />
                </span>
              ) : (
                <Code key={segmentIndex} text={segment.text} language={language} />
              ),
            )
          ) : (
            <Code text={line.text || ' '} language={language} tokens={lineTokens} />
          )}
        </span>
      </div>
    );
  });
}

function computeWordPairs(diff: FileDiff | null): Map<string, DiffSegment[]> {
  const result = new Map<string, DiffSegment[]>();
  if (!diff) return result;
  for (const hunk of diff.hunks) {
    let index = 0;
    while (index < hunk.lines.length) {
      const line = hunk.lines[index]!;
      if (line.kind !== 'del') {
        index++;
        continue;
      }
      const deletions: number[] = [];
      while (index < hunk.lines.length && hunk.lines[index]!.kind === 'del') deletions.push(index++);
      const additions: number[] = [];
      while (index < hunk.lines.length && hunk.lines[index]!.kind === 'add') additions.push(index++);
      const count = Math.min(deletions.length, additions.length, 40);
      for (let k = 0; k < count; k++) {
        const delIndex = deletions[k]!;
        const addIndex = additions[k]!;
        const delText = hunk.lines[delIndex]!.text;
        const addText = hunk.lines[addIndex]!.text;
        const words = wordDiff(delText, addText);
        result.set(`${hunk.id}:${delIndex}`, words.old);
        result.set(`${hunk.id}:${addIndex}`, words.new);
      }
    }
  }
  return result;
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

type SplitLine = DiffHunk['lines'][number];

function Code({
  text,
  language,
  tokens,
}: {
  text: string;
  language: string | null;
  tokens?: HighlightToken[];
}) {
  const fragment = useMemo(() => (tokens ? [] : tokenizeFragment(text, language)), [text, language, tokens]);
  const resolved = tokens ?? fragment;
  return (
    <>
      {resolved.map((token, index) =>
        token.type ? (
          <span
            key={index}
            className={`tok ${token.type
              .split(' ')
              .map((type) => `tok-${type}`)
              .join(' ')}`}
          >
            {token.text}
          </span>
        ) : (
          token.text
        ),
      )}
    </>
  );
}

/** Pairs deletions with the additions that replace them, side by side. */
function buildSplitRows(
  lines: SplitLine[],
): Array<{ left?: { line: SplitLine; index: number }; right?: { line: SplitLine; index: number } }> {
  const rows: Array<{
    left?: { line: SplitLine; index: number };
    right?: { line: SplitLine; index: number };
  }> = [];
  let index = 0;
  let lastKind: SplitLine['kind'] | null = null;
  while (index < lines.length) {
    const line = lines[index]!;
    if (line.kind === 'context') {
      rows.push({ left: { line, index }, right: { line, index } });
      lastKind = 'context';
      index++;
      continue;
    }
    if (line.kind === 'meta') {
      // "No newline at end of file" belongs to the side it follows.
      if (lastKind === 'add') rows.push({ right: { line, index } });
      else rows.push({ left: { line, index } });
      index++;
      continue;
    }
    const deletions: number[] = [];
    const additions: number[] = [];
    while (index < lines.length && lines[index]!.kind === 'del') deletions.push(index++);
    while (index < lines.length && lines[index]!.kind === 'add') additions.push(index++);
    lastKind = additions.length > 0 ? 'add' : 'del';
    const count = Math.max(deletions.length, additions.length);
    for (let offset = 0; offset < count; offset++) {
      const left =
        deletions[offset] === undefined
          ? undefined
          : { line: lines[deletions[offset]!]!, index: deletions[offset]! };
      const right =
        additions[offset] === undefined
          ? undefined
          : { line: lines[additions[offset]!]!, index: additions[offset]! };
      rows.push({ left, right });
    }
  }
  return rows;
}

function SplitCell({
  hunkId,
  cell,
  side,
  pairs,
  language,
  tokens,
  onLineMenu,
}: {
  hunkId: string;
  cell?: { line: SplitLine; index: number };
  side: 'old' | 'new';
  pairs: Map<string, DiffSegment[]>;
  language: string | null;
  tokens: HighlightToken[][] | null;
  onLineMenu?: (
    event: { clientX: number; clientY: number; preventDefault: () => void },
    text: string,
  ) => void;
}) {
  if (!cell) return <span className="git-diff-split-cell empty" />;
  const { line, index } = cell;
  const lineTokens = tokens?.[index];
  if (line.kind === 'meta') {
    return (
      <span className="git-diff-split-cell meta">
        <Code text={line.text} language={language} tokens={lineTokens} />
      </span>
    );
  }
  const segments = pairs.get(`${hunkId}:${index}`);
  const number = side === 'old' ? line.oldLine : line.newLine;
  const sign = line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' ';
  return (
    <span
      className={`git-diff-split-cell ${line.kind}`}
      onContextMenu={(event) => onLineMenu?.(event, line.text)}
    >
      <span className="git-diff-split-no">{number ?? ''}</span>
      <span className="git-diff-sign">{sign}</span>
      <span className="git-diff-code">
        {segments ? (
          segments.map((segment, segmentIndex) =>
            segment.changed ? (
              <span key={segmentIndex} className={line.kind === 'add' ? 'word-add' : 'word-del'}>
                <Code text={segment.text} language={language} />
              </span>
            ) : (
              <Code key={segmentIndex} text={segment.text} language={language} />
            ),
          )
        ) : (
          <Code text={line.text || ' '} language={language} tokens={lineTokens} />
        )}
      </span>
    </span>
  );
}

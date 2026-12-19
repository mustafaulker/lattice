import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type RefCallback,
  type RefObject,
} from 'react';
import type { DiffHunk, FileDiff } from '@lattice/protocol';
import { useVirtualizer, type Virtualizer } from '@tanstack/react-virtual';
import { Checkbox, ContextMenu, type MenuEntry } from '@lattice/ui/core';
import { lineTokens, splitRows, unifiedRows, widestLine, wordSegments, type DiffRow } from './diffRows';
import { ensureLanguage, languageForPath, tokenizeFragment, type HighlightToken } from './highlight';

/** Row heights from git.css. */
const HEAD_HEIGHT = 30;
const LINE_HEIGHT = 21;
/** Up to this many rows everything is rendered, so text selection can span the whole diff. */
const RENDER_ALL = 400;
const NO_LINES: number[] = [];

export interface DiffBodyProps {
  diff: FileDiff;
  mode: 'unified' | 'split';
  wrap: boolean;
  interactive?: boolean;
  selectedHunks?: string[];
  selectedLines?: Record<string, number[]>;
  onToggleHunk?: (id: string) => void;
  onToggleLine?: (hunkId: string, index: number) => void;
  onCopy?: (text: string) => void;
}

type OpenMenu = (event: { clientX: number; clientY: number; preventDefault(): void }, text: string) => void;

export function DiffBody(props: DiffBodyProps) {
  const { diff, mode, onCopy } = props;
  const language = useLoadedLanguage(diff.path);
  const [menu, setMenu] = useState<{ x: number; y: number; text: string } | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  // A reloaded diff invalidates the text the menu captured.
  useEffect(() => setMenu(null), [diff]);

  const canCopy = onCopy !== undefined;
  const openMenu = useCallback<OpenMenu>(
    (event, text) => {
      if (!canCopy) return;
      event.preventDefault();
      setMenu({ x: event.clientX, y: event.clientY, text });
    },
    [canCopy],
  );

  return (
    <>
      {mode === 'split' ? (
        <SplitBody {...props} language={language} openMenu={openMenu} />
      ) : (
        <UnifiedBody
          {...props}
          language={language}
          openMenu={openMenu}
          menuOpen={menu !== null}
          bodyRef={bodyRef}
        />
      )}
      {menu && onCopy && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={(reason) => {
            setMenu(null);
            // Only the keyboard hands focus back; a click elsewhere belongs to
            // whatever was clicked.
            if (reason === 'select' || reason === 'escape') bodyRef.current?.focus();
          }}
          entries={
            [
              { label: 'Copy Line', icon: 'copy', onSelect: () => onCopy(menu.text) },
              { label: 'Copy File Path', icon: 'file', onSelect: () => onCopy(diff.path) },
            ] satisfies MenuEntry[]
          }
        />
      )}
    </>
  );
}

/** The grammar name for a path once Prism has it; null before that and for unknown files. */
function useLoadedLanguage(path: string): string | null {
  const language = useMemo(() => languageForPath(path), [path]);
  const [loaded, setLoaded] = useState<string | null>(null);
  useEffect(() => {
    if (!language) return;
    let alive = true;
    void ensureLanguage(language).then((ready) => {
      if (alive && ready) setLoaded(language);
    });
    return () => {
      alive = false;
    };
  }, [language]);
  return loaded === language ? language : null;
}

interface HunkWindow {
  hunk: DiffHunk;
  number: number;
  /** Height of the rows of this hunk that are skipped above and below the rendered ones. */
  before: number;
  after: number;
  /** Indexes into the row list, without the head. */
  rows: number[];
}

/** Rows around the viewport, grouped by hunk so each hunk's head stays in view while it scrolls. */
function useDiffWindow(rows: DiffRow[], scrollRef: RefObject<HTMLDivElement | null>, wrap = false) {
  const getItemKey = useCallback(
    (index: number) => {
      const row = rows[index]!;
      return row.kind === 'head' ? row.hunk.id : `${row.hunk.id}/${row.left ?? ''}/${row.right ?? ''}`;
    },
    [rows],
  );
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    getItemKey,
    estimateSize: (index) => (rows[index]!.kind === 'head' ? HEAD_HEIGHT : LINE_HEIGHT),
    overscan: rows.length <= RENDER_ALL ? rows.length : 30,
    scrollPaddingStart: HEAD_HEIGHT,
    initialRect: { width: 0, height: 900 },
  });
  useEffect(() => virtualizer.measure(), [wrap, virtualizer]);

  const bounds = useMemo(() => {
    const list: Array<{ head: number; last: number }> = [];
    rows.forEach((row, index) => {
      if (row.kind === 'head') list.push({ head: index, last: index });
      else list[list.length - 1]!.last = index;
    });
    return list;
  }, [rows]);

  const items = virtualizer.getVirtualItems();
  const total = virtualizer.getTotalSize();
  const first = items[0]?.index ?? 0;
  const last = items[items.length - 1]?.index ?? -1;
  const at = (index: number) => virtualizer.measurementsCache[index]!;
  const visible = bounds
    .map((bound, index) => ({ ...bound, number: index + 1 }))
    .filter((bound) => bound.last >= first && bound.head <= last);
  const hunks = visible.map<HunkWindow>(({ head, last: end, number }) => {
    const from = Math.max(first, head + 1);
    const to = Math.min(last, end);
    const shown = Array.from({ length: Math.max(0, to - from + 1) }, (_, offset) => from + offset);
    return {
      hunk: rows[head]!.hunk,
      number,
      before: shown.length > 0 ? at(from).start - at(head).end : 0,
      after: at(end).end - (shown.length > 0 ? at(to).end : at(head).end),
      rows: shown,
    };
  });
  return {
    virtualizer,
    hunks,
    top: visible[0] ? at(visible[0].head).start : 0,
    bottom: visible.length > 0 ? total - at(visible[visible.length - 1]!.last).end : total,
  };
}

function Gap({ height }: { height: number }) {
  return height > 0 ? <div style={{ height }} /> : null;
}

/** Reserves the width of the longest line, which may not be rendered. */
function Widest({ rows, hunks, gutter }: { rows: DiffRow[]; hunks: DiffHunk[]; gutter: number }) {
  const columns = useMemo(() => (rows.length > RENDER_ALL ? widestLine(hunks) : 0), [rows, hunks]);
  return columns > 0 ? <div style={{ width: `calc(${columns}ch + ${gutter}px)` }} /> : null;
}

function UnifiedBody({
  diff,
  wrap,
  interactive,
  selectedHunks,
  selectedLines,
  onToggleHunk,
  onToggleLine,
  onCopy,
  language,
  openMenu,
  menuOpen,
  bodyRef,
}: DiffBodyProps & {
  language: string | null;
  openMenu: OpenMenu;
  menuOpen: boolean;
  bodyRef: RefObject<HTMLDivElement | null>;
}) {
  const rows = useMemo(() => unifiedRows(diff.hunks), [diff]);
  const { virtualizer, hunks, top, bottom } = useDiffWindow(rows, bodyRef, wrap);
  const [cursor, setCursor] = useState<number | null>(null);
  const toggleLine = useLatestCallback(onToggleLine);
  const toggleHunk = useLatestCallback(onToggleHunk);
  const current = cursor === null ? undefined : rows[cursor];

  const moveCursor = (step: 1 | -1) => {
    let next = cursor ?? (step > 0 ? -1 : rows.length);
    do next += step;
    while (rows[next]?.kind === 'head');
    if (!rows[next]) return;
    setCursor(next);
    virtualizer.scrollToIndex(next, { align: 'auto' });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Keys pressed on a checkbox, button or link inside the body keep
    // their own meaning; only the body itself drives the cursor.
    if (event.target !== event.currentTarget) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      moveCursor(event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (current?.kind !== 'line') return;
    const line = current.hunk.lines[current.left!]!;
    if (event.key === ' ' && interactive) {
      event.preventDefault();
      if (event.shiftKey) toggleHunk(current.hunk.id);
      else if (line.kind === 'add' || line.kind === 'del') toggleLine(current.hunk.id, current.left!);
    } else if (event.key === 'Enter' && onCopy && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      onCopy(line.text);
    } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      const box = event.currentTarget.querySelector('.git-diff-line.keyboard')?.getBoundingClientRect();
      openMenu(
        { clientX: box?.left ?? 0, clientY: box?.bottom ?? 0, preventDefault: () => undefined },
        line.text,
      );
    }
  };

  return (
    <div
      ref={bodyRef}
      className={`git-diff-body unified ${wrap ? 'wrap' : ''}`}
      tabIndex={0}
      role="group"
      aria-label={
        interactive
          ? 'Diff. Arrow keys move between lines, Enter copies, Space picks the line, Shift+Space the hunk.'
          : 'Diff. Arrow keys move between lines, Enter copies the line.'
      }
      onBlur={() => {
        if (!menuOpen) setCursor(null);
      }}
      onKeyDown={onKeyDown}
    >
      {!wrap && <Widest rows={rows} hunks={diff.hunks} gutter={160} />}
      <Gap height={top} />
      {hunks.map(({ hunk, number, before, after, rows: shown }) => {
        const picked = selectedLines?.[hunk.id] ?? NO_LINES;
        return (
          <div className="git-hunk" key={hunk.id}>
            <HunkHead
              hunk={hunk}
              number={number}
              checked={interactive ? Boolean(selectedHunks?.includes(hunk.id)) : undefined}
              onToggle={toggleHunk}
            />
            <Gap height={before} />
            {shown.map((rowIndex) => {
              const index = (rows[rowIndex] as Extract<DiffRow, { kind: 'line' }>).left!;
              return (
                <UnifiedLine
                  key={index}
                  hunk={hunk}
                  index={index}
                  rowIndex={rowIndex}
                  language={language}
                  active={cursor === rowIndex}
                  selectable={onToggleLine !== undefined}
                  picked={picked.includes(index)}
                  onToggle={toggleLine}
                  openMenu={openMenu}
                  measure={wrap ? virtualizer.measureElement : undefined}
                />
              );
            })}
            <Gap height={after} />
          </div>
        );
      })}
      <Gap height={bottom} />
    </div>
  );
}

const HunkHead = memo(function HunkHead({
  hunk,
  number,
  checked,
  onToggle,
}: {
  hunk: DiffHunk;
  number: number;
  /** Undefined when hunks cannot be picked. */
  checked?: boolean;
  onToggle: (id: string) => void;
}) {
  return (
    <div className={`git-hunk-head ${number === 1 ? 'first' : ''}`}>
      <span className="git-diff-sticky">
        {checked !== undefined && (
          <span className="git-hunk-check">
            <Checkbox checked={checked} onChange={() => onToggle(hunk.id)} label={`Select hunk ${number}`} />
          </span>
        )}
        <span className="git-hunk-range">
          @@ −{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@
        </span>
        {hunk.section && <span className="git-hunk-section">{hunk.section}</span>}
      </span>
    </div>
  );
});

const UnifiedLine = memo(function UnifiedLine({
  hunk,
  index,
  rowIndex,
  language,
  active,
  selectable,
  picked,
  onToggle,
  openMenu,
  measure,
}: {
  hunk: DiffHunk;
  index: number;
  rowIndex: number;
  language: string | null;
  active: boolean;
  selectable: boolean;
  picked: boolean;
  onToggle: (hunkId: string, index: number) => void;
  openMenu: OpenMenu;
  measure?: Virtualizer<HTMLDivElement, HTMLDivElement>['measureElement'];
}) {
  const line = hunk.lines[index]!;
  const common = {
    ref: measure as RefCallback<HTMLDivElement> | undefined,
    'data-index': rowIndex,
  };
  if (line.kind === 'meta') {
    return (
      <div {...common} className={`git-diff-line meta ${active ? 'keyboard' : ''}`}>
        <span className="git-diff-sign">\</span>
        <LineCode hunk={hunk} index={index} language={language} />
      </div>
    );
  }
  return (
    <div
      {...common}
      className={`git-diff-line ${line.kind} ${selectable ? 'selectable' : ''} ${active ? 'keyboard' : ''}`}
      onContextMenu={(event: MouseEvent) => openMenu(event, line.text)}
    >
      {selectable && (
        <span className="git-line-check-cell">
          {line.kind !== 'context' && (
            <button
              type="button"
              className={`git-line-check ${picked ? 'on' : ''}`}
              tabIndex={-1}
              title="Include this line"
              aria-label="Include this line"
              aria-pressed={picked}
              onClick={() => onToggle(hunk.id, index)}
            />
          )}
        </span>
      )}
      <span className="git-diff-old">{line.oldLine ?? ''}</span>
      <span className="git-diff-new">{line.newLine ?? ''}</span>
      <span className="git-diff-sign">{signOf(line.kind)}</span>
      <LineCode hunk={hunk} index={index} language={language} />
    </div>
  );
});

function SplitBody({
  diff,
  interactive,
  selectedHunks,
  onToggleHunk,
  language,
  openMenu,
}: DiffBodyProps & { language: string | null; openMenu: OpenMenu }) {
  const oldPane = useRef<HTMLDivElement>(null);
  const newPane = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => splitRows(diff.hunks), [diff]);
  const { hunks, top, bottom } = useDiffWindow(rows, oldPane);
  const toggleHunk = useLatestCallback(onToggleHunk);
  // The panes scroll vertically on their own; keep the two sides on the same row.
  const follow = (from: HTMLDivElement | null, to: HTMLDivElement | null) => {
    if (from && to && to.scrollTop !== from.scrollTop) to.scrollTop = from.scrollTop;
  };

  return (
    <div className="git-diff-body split" role="group" aria-label="Diff, side by side">
      <div className="git-diff-split">
        {(['old', 'new'] as const).map((side) => (
          <div
            className={`git-diff-pane ${side}`}
            key={side}
            ref={side === 'old' ? oldPane : newPane}
            onScroll={() =>
              side === 'old'
                ? follow(oldPane.current, newPane.current)
                : follow(newPane.current, oldPane.current)
            }
          >
            <Widest rows={rows} hunks={diff.hunks} gutter={90} />
            <Gap height={top} />
            {hunks.map(({ hunk, number, before, after, rows: shown }) => (
              <div className="git-hunk" key={hunk.id}>
                {side === 'old' ? (
                  <HunkHead
                    hunk={hunk}
                    number={number}
                    checked={interactive ? Boolean(selectedHunks?.includes(hunk.id)) : undefined}
                    onToggle={toggleHunk}
                  />
                ) : (
                  <div className={`git-hunk-head spacer ${number === 1 ? 'first' : ''}`} aria-hidden="true" />
                )}
                <Gap height={before} />
                {shown.map((rowIndex) => {
                  const row = rows[rowIndex] as Extract<DiffRow, { kind: 'line' }>;
                  return (
                    <SplitCell
                      key={rowIndex}
                      hunk={hunk}
                      index={side === 'old' ? row.left : row.right}
                      side={side}
                      language={language}
                      openMenu={openMenu}
                    />
                  );
                })}
                <Gap height={after} />
              </div>
            ))}
            <Gap height={bottom} />
          </div>
        ))}
      </div>
    </div>
  );
}

const SplitCell = memo(function SplitCell({
  hunk,
  index,
  side,
  language,
  openMenu,
}: {
  hunk: DiffHunk;
  index?: number;
  side: 'old' | 'new';
  language: string | null;
  openMenu: OpenMenu;
}) {
  if (index === undefined) return <span className="git-diff-split-cell empty" />;
  const line = hunk.lines[index]!;
  if (line.kind === 'meta') {
    return (
      <span className="git-diff-split-cell meta">
        <LineCode hunk={hunk} index={index} language={language} />
      </span>
    );
  }
  return (
    <span
      className={`git-diff-split-cell ${line.kind}`}
      onContextMenu={(event) => openMenu(event, line.text)}
    >
      <span className="git-diff-split-no">{(side === 'old' ? line.oldLine : line.newLine) ?? ''}</span>
      <span className="git-diff-sign">{signOf(line.kind)}</span>
      <LineCode hunk={hunk} index={index} language={language} />
    </span>
  );
});

function signOf(kind: string): string {
  return kind === 'add' ? '+' : kind === 'del' ? '−' : ' ';
}

/** Code of one line: coloured with its hunk, or word by word when it replaces another line. */
function LineCode({ hunk, index, language }: { hunk: DiffHunk; index: number; language: string | null }) {
  const line = hunk.lines[index]!;
  const segments = useMemo(() => wordSegments(hunk, index), [hunk, index]);
  return (
    <span className="git-diff-code">
      {segments ? (
        segments.map((segment, position) =>
          segment.changed ? (
            <span key={position} className={line.kind === 'add' ? 'word-add' : 'word-del'}>
              <Tokens tokens={tokenizeFragment(segment.text, language)} />
            </span>
          ) : (
            <Tokens key={position} tokens={tokenizeFragment(segment.text, language)} />
          ),
        )
      ) : (
        <Tokens tokens={lineTokens(hunk, index, language) ?? tokenizeFragment(line.text || ' ', language)} />
      )}
    </span>
  );
}

function Tokens({ tokens }: { tokens: HighlightToken[] }) {
  return tokens.map((token, index) =>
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
  );
}

/** A callback that never changes, so memoized rows survive new handlers from the parent. */
function useLatestCallback<A extends unknown[]>(callback: ((...args: A) => void) | undefined) {
  const latest = useRef(callback);
  latest.current = callback;
  return useCallback((...args: A) => latest.current?.(...args), []);
}

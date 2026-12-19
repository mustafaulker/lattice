import type { DiffHunk, DiffLine } from '@lattice/protocol';
import { similarity, wordDiff, type DiffSegment } from './diffWords';
import { tokenizeLines, type HighlightToken } from './highlight';

/** One row of the diff body. Split rows hold a line per side; the unified view only uses `left`. */
export type DiffRow =
  { kind: 'head'; hunk: DiffHunk } | { kind: 'line'; hunk: DiffHunk; left?: number; right?: number };

/** Above this size a hunk is coloured line by line, only where it is visible. */
const MAX_HUNK_TOKENS = 4000;
/** Longer runs of replaced lines are rarely the same lines, so they are not compared word by word. */
const MAX_WORD_PAIRS = 40;
/** Below this the words of two lines match by chance. */
const MIN_SIMILARITY = 0.5;
const TAB_SIZE = 8;

export function unifiedRows(hunks: DiffHunk[]): DiffRow[] {
  return hunks.flatMap<DiffRow>((hunk) => [
    { kind: 'head', hunk },
    ...hunk.lines.map<DiffRow>((_line, index) => ({ kind: 'line', hunk, left: index })),
  ]);
}

export function splitRows(hunks: DiffHunk[]): DiffRow[] {
  return hunks.flatMap<DiffRow>((hunk) => [
    { kind: 'head', hunk },
    ...pairLines(hunk.lines).map<DiffRow>((pair) => ({ kind: 'line', hunk, ...pair })),
  ]);
}

/** Pairs deletions with the additions that replace them, side by side. */
function pairLines(lines: DiffLine[]): Array<{ left?: number; right?: number }> {
  const rows: Array<{ left?: number; right?: number }> = [];
  let lastKind: DiffLine['kind'] | null = null;
  let index = 0;
  while (index < lines.length) {
    const { kind } = lines[index]!;
    if (kind === 'context') {
      rows.push({ left: index, right: index });
      lastKind = kind;
      index++;
    } else if (kind === 'meta') {
      // "No newline at end of file" belongs to the side it follows.
      rows.push(lastKind === 'add' ? { right: index } : { left: index });
      index++;
    } else {
      const { deletions, additions, next } = changeBlock(lines, index);
      for (let offset = 0; offset < Math.max(deletions.length, additions.length); offset++) {
        rows.push({ left: deletions[offset], right: additions[offset] });
      }
      lastKind = additions.length > 0 ? 'add' : 'del';
      index = next;
    }
  }
  return rows;
}

/** Deletions and the additions right after them, starting at `index`. */
function changeBlock(
  lines: DiffLine[],
  index: number,
): { deletions: number[]; additions: number[]; next: number } {
  const deletions: number[] = [];
  const additions: number[] = [];
  while (lines[index]?.kind === 'del') deletions.push(index++);
  while (lines[index]?.kind === 'add') additions.push(index++);
  return { deletions, additions, next: index };
}

const partners = new WeakMap<DiffHunk, Map<number, number>>();

/** The most similar line that replaces, or is replaced by, a line of the hunk. */
function partnersOf(hunk: DiffHunk): Map<number, number> {
  const known = partners.get(hunk);
  if (known) return known;
  const map = new Map<number, number>();
  let index = 0;
  while (index < hunk.lines.length) {
    if (hunk.lines[index]!.kind !== 'del') {
      index++;
      continue;
    }
    const { deletions, additions, next } = changeBlock(hunk.lines, index);
    let first = 0;
    for (const deletion of deletions.slice(0, MAX_WORD_PAIRS)) {
      let best = { at: -1, score: MIN_SIMILARITY };
      for (let at = first; at < Math.min(additions.length, MAX_WORD_PAIRS); at++) {
        const score = similarity(hunk.lines[deletion]!.text, hunk.lines[additions[at]!]!.text);
        if (score > best.score) best = { at, score };
      }
      if (best.at === -1) continue;
      map.set(deletion, additions[best.at]!);
      map.set(additions[best.at]!, deletion);
      first = best.at + 1;
    }
    index = next;
  }
  partners.set(hunk, map);
  return map;
}

/** Changed and unchanged words of a replaced line, or null when there is nothing to compare it with. */
export function wordSegments(hunk: DiffHunk, index: number): DiffSegment[] | null {
  const partner = partnersOf(hunk).get(index);
  if (partner === undefined) return null;
  const line = hunk.lines[index]!;
  const other = hunk.lines[partner]!;
  return line.kind === 'del' ? wordDiff(line.text, other.text).old : wordDiff(other.text, line.text).new;
}

const hunkTokens = new WeakMap<DiffHunk, { language: string; tokens: HighlightToken[][] }>();

/** Colours of a line, read with the rest of its hunk so block comments and strings stay intact. */
export function lineTokens(
  hunk: DiffHunk,
  index: number,
  language: string | null,
): HighlightToken[] | undefined {
  if (!language || hunk.lines.length > MAX_HUNK_TOKENS) return undefined;
  let entry = hunkTokens.get(hunk);
  if (entry?.language !== language) {
    const text = hunk.lines.map((line) => line.text);
    entry = { language, tokens: tokenizeLines(text, language) };
    hunkTokens.set(hunk, entry);
  }
  return entry.tokens[index];
}

/** Columns of the longest line: rows that are not rendered still count for sideways scrolling. */
export function widestLine(hunks: DiffHunk[]): number {
  let widest = 0;
  for (const hunk of hunks) {
    for (const { text } of hunk.lines) {
      let columns = 0;
      for (const char of text) {
        if (char === '\t') columns += TAB_SIZE - (columns % TAB_SIZE);
        else columns += char.codePointAt(0)! >= 0x1100 ? 2 : 1;
      }
      widest = Math.max(widest, columns);
    }
  }
  return widest;
}

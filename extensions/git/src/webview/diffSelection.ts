import type { FileDiff } from '@lattice/protocol';

/** Hunks and lines (by hunk id) picked in a diff. */
export interface DiffSelection {
  hunks: string[];
  lines: Record<string, number[]>;
}

/** True when both diffs show the same changes. */
export function sameDiff(a: FileDiff | null, b: FileDiff | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.path === b.path &&
    a.patchPrefix === b.patchPrefix &&
    a.hunks.length === b.hunks.length &&
    a.hunks.every((hunk, index) => hunk.id === b.hunks[index]!.id)
  );
}

/** The content hash of a hunk id; the position in front of it moves with edits above the hunk. */
function contentOf(hunkId: string): string {
  return hunkId.slice(hunkId.lastIndexOf(':') + 1);
}

/**
 * Moves a selection to a reloaded diff. Only unchanged hunks keep their pick,
 * so a change nobody has seen is never selected, unless everything was.
 */
export function carrySelection(
  previous: FileDiff | null,
  next: FileDiff | null,
  selection: DiffSelection,
): DiffSelection {
  if (!next) return { hunks: [], lines: {} };
  const unmatched = [...(previous?.hunks ?? [])];
  const all = unmatched.every((hunk) => selection.hunks.includes(hunk.id));
  const carried: DiffSelection = { hunks: [], lines: {} };
  for (const hunk of next.hunks) {
    const index = unmatched.findIndex((item) => contentOf(item.id) === contentOf(hunk.id));
    const source = index === -1 ? undefined : unmatched.splice(index, 1)[0]!.id;
    if (all || (source && selection.hunks.includes(source))) carried.hunks.push(hunk.id);
    const lines = source && selection.lines[source];
    if (lines) carried.lines[hunk.id] = lines;
  }
  return carried;
}

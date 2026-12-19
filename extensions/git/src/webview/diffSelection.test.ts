import { describe, expect, it } from 'vitest';
import { parseUnifiedDiff, type FileDiff } from '@lattice/protocol';
import { carrySelection } from './diffSelection';

function diff(...hunks: Array<[start: number, added: string]>): FileDiff {
  const body = hunks.map(([start, added]) => `@@ -${start},1 +${start},2 @@\n line\n+${added}`).join('\n');
  return parseUnifiedDiff(`diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n${body}\n`)[0]!;
}

describe('carrySelection', () => {
  const before = diff([1, 'one'], [10, 'two'], [20, 'three']);
  const [one, two, three] = before.hunks.map((hunk) => hunk.id) as [string, string, string];

  it('follows hunks that only moved', () => {
    const after = diff([1, 'new'], [5, 'one'], [14, 'two'], [24, 'three']);
    const carried = carrySelection(before, after, { hunks: [two], lines: { [three]: [1] } });
    expect(carried).toEqual({ hunks: [after.hunks[2]!.id], lines: { [after.hunks[3]!.id]: [1] } });
  });

  it('drops hunks whose content changed', () => {
    const after = diff([1, 'one'], [10, 'two and more'], [20, 'three']);
    const carried = carrySelection(before, after, { hunks: [one, two], lines: { [two]: [1] } });
    expect(carried).toEqual({ hunks: [one], lines: {} });
  });
});

export interface DiffSegment {
  text: string;
  changed: boolean;
}

export function wordDiff(oldText: string, newText: string): { old: DiffSegment[]; new: DiffSegment[] } {
  const oldTokens = tokenize(oldText);
  const newTokens = tokenize(newText);
  // Marking a whole long line would say no more than the colour of the line does.
  if (oldTokens.length * newTokens.length > 40_000) {
    return { old: [{ text: oldText, changed: false }], new: [{ text: newText, changed: false }] };
  }

  const n = oldTokens.length;
  const m = newTokens.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] =
        oldTokens[i] === newTokens[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }

  const oldChanged = new Set<number>();
  const newChanged = new Set<number>();
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (oldTokens[i] === newTokens[j]) {
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      oldChanged.add(i++);
    } else {
      newChanged.add(j++);
    }
  }
  while (i < n) oldChanged.add(i++);
  while (j < m) newChanged.add(j++);

  return {
    old: buildSegments(oldTokens, oldChanged),
    new: buildSegments(newTokens, newChanged),
  };
}

/** Share of the words that two lines have in common, from 0 to 1. */
export function similarity(oldText: string, newText: string): number {
  const left = new Map<string, number>();
  const words = (text: string) => text.match(/[\p{L}\p{N}_]+/gu) ?? [];
  let total = 0;
  let common = 0;
  for (const word of words(oldText)) {
    left.set(word, (left.get(word) ?? 0) + 1);
    total += word.length;
  }
  for (const word of words(newText)) {
    const count = left.get(word) ?? 0;
    if (count > 0) common += 2 * word.length;
    left.set(word, count - 1);
    total += word.length;
  }
  return total === 0 ? 0 : common / total;
}

function tokenize(text: string): string[] {
  return text.match(/[\p{L}\p{N}_]+|\s+|[^\s\p{L}\p{N}_]/gu) ?? [];
}

function buildSegments(tokens: string[], changed: Set<number>): DiffSegment[] {
  const segments: DiffSegment[] = [];
  tokens.forEach((text, index) => {
    // A space or sign between two changed words belongs to them; single marks would look torn.
    const isBetween = changed.has(index - 1) && changed.has(index + 1) && !/[\p{L}\p{N}_]/u.test(text);
    const isChanged = changed.has(index) || isBetween;
    const last = segments[segments.length - 1];
    if (last && last.changed === isChanged) last.text += text;
    else segments.push({ text, changed: isChanged });
  });
  return segments;
}

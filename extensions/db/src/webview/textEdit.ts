/**
 * Applies what a text field shows to the text it was given. A browser field turns every line ending
 * into \n, so only the edited part may come from it; the rest keeps its own line endings.
 */
export function applyTextEdit(original: string, edited: string): string {
  if (!original.includes('\r')) return edited;
  const units = original.match(/\r\n|[^]/g) ?? [];
  const shown = units.map((unit) => (unit[0] === '\r' ? '\n' : unit)).join('');
  if (shown === edited) return original;

  const limit = Math.min(shown.length, edited.length);
  let start = 0;
  while (start < limit && shown[start] === edited[start]) start++;
  let end = 0;
  while (end < limit - start && shown.at(-1 - end) === edited.at(-1 - end)) end++;

  const ending = units.find((unit) => unit[0] === '\r' || unit === '\n')!;
  const inserted = edited.slice(start, edited.length - end).replace(/\n/g, ending);
  return units.slice(0, start).join('') + inserted + units.slice(units.length - end).join('');
}

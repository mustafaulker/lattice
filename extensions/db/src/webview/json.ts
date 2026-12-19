const TOKENS = /"(?:[^"\\]|\\.)*"|[[\]{},:]|[^\s[\]{},:"]+/g;

/**
 * Indents JSON and leaves every token as it is, because parsing would round long numbers. Returns
 * null for a text that is not a JSON object or list.
 */
export function formatJson(text: string): string | null {
  if (!/^\s*[[{]/.test(text)) return null;
  try {
    JSON.parse(text);
  } catch {
    return null;
  }
  let result = '';
  let depth = 0;
  let previous = '';
  const line = () => `\n${'  '.repeat(depth)}`;
  for (const [token] of text.matchAll(TOKENS)) {
    const closes = token === ']' || token === '}';
    if (closes) depth--;
    const opened = previous === '[' || previous === '{';
    if (closes ? !opened : opened || previous === ',') result += line();
    result += token === ':' ? ': ' : token;
    if (token === '[' || token === '{') depth++;
    previous = token;
  }
  return result;
}

const ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', a: '\x07' };

/**
 * Splits a command line as redis-cli does: whitespace separates arguments, double quotes know
 * escapes such as \n and \x41, and single quotes only \'. An empty pair of quotes is an argument.
 */
export function splitRedisCommand(line: string): string[] {
  const args: string[] = [];
  let index = 0;
  while (index < line.length) {
    if (/\s/.test(line[index]!)) {
      index++;
      continue;
    }
    let value = '';
    while (index < line.length && !/\s/.test(line[index]!)) {
      const quote = line[index]!;
      if (quote !== '"' && quote !== "'") {
        value += line[index++]!;
        continue;
      }
      index++;
      while (index < line.length && line[index] !== quote) {
        const [text, length] = quote === '"' ? readEscape(line, index) : readSingle(line, index);
        value += text;
        index += length;
      }
      if (index >= line.length) throw new Error(`A closing ${quote} is missing.`);
      index++;
      if (index < line.length && !/\s/.test(line[index]!)) {
        throw new Error('Put a space after a closing quote.');
      }
    }
    args.push(value);
  }
  return args;
}

function readEscape(line: string, index: number): [string, number] {
  if (line[index] !== '\\' || index + 1 >= line.length) return [line[index]!, 1];
  const hex = /^x([0-9a-f]{2})/i.exec(line.slice(index + 1, index + 4))?.[1];
  if (hex) {
    const code = Number.parseInt(hex, 16);
    if (code > 0x7f) throw new Error(`\\x${hex} is a raw byte, which this console cannot send.`);
    return [String.fromCharCode(code), 4];
  }
  const next = line[index + 1]!;
  return [ESCAPES[next] ?? next, 2];
}

function readSingle(line: string, index: number): [string, number] {
  return line[index] === '\\' && line[index + 1] === "'" ? ["'", 2] : [line[index]!, 1];
}

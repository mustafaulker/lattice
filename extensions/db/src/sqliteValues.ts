import { quoteIdent } from '@lattice/protocol';

/** A value as SQLite stores it: the type belongs to the value, not to the column. */
export type Cell = null | bigint | number | string | Uint8Array | RawText;

/** Text that is not valid in the encoding of the database. It is shown, but cannot be edited. */
export class RawText {
  constructor(readonly bytes: Uint8Array) {}
}

/** The exact text of a value. A real never looks like an integer: `1.0` and `1`. */
export function showCell(cell: Cell): string | null {
  if (cell === null || typeof cell === 'string') return cell;
  if (typeof cell === 'bigint') return String(cell);
  if (typeof cell === 'number') return showReal(cell);
  if (cell instanceof RawText) return `cast(${blobLiteral(cell.bytes)} as text)`;
  return blobLiteral(cell);
}

/** The shortest text that reads back as the same number. */
function showReal(value: number): string {
  if (Object.is(value, -0)) return '-0.0';
  if (!Number.isFinite(value)) return value > 0 ? 'Inf' : '-Inf';
  const text = String(value);
  return /^-?\d+$/.test(text) ? `${text}.0` : text;
}

function blobLiteral(bytes: Uint8Array): string {
  return `x'${Buffer.from(bytes).toString('hex')}'`;
}

export function parseBlob(text: string): Uint8Array | undefined {
  const hex = /^x'((?:[0-9a-f]{2})*)'$/i.exec(text)?.[1];
  return hex === undefined ? undefined : Buffer.from(hex, 'hex');
}

export function typeName(cell: Cell): string {
  if (cell === null) return '';
  if (typeof cell === 'bigint') return 'integer';
  if (typeof cell === 'number') return 'real';
  return cell instanceof Uint8Array ? 'blob' : 'text';
}

/** Digits and exponent of a decimal number: the same for `1.50` and `1.5`, another one once rounded. */
function decimal(text: string): string | undefined {
  const match = /^\s*([+-]?)(\d*)\.?(\d*)(?:e([+-]?\d+))?\s*$/i.exec(text);
  if (!match) return undefined;
  const [, sign, whole = '', fraction = '', exponent = '0'] = match;
  if (!whole && !fraction) return undefined;
  const digits = (whole + fraction).replace(/^0+/, '');
  const significant = digits.replace(/0+$/, '');
  if (!significant) return '0';
  const scale = Number(exponent) - fraction.length + digits.length - significant.length;
  return `${sign === '-' ? '-' : ''}${significant}e${scale}`;
}

/** The number a text stands for, unless SQLite could only store it rounded. */
export function parseNumber(text: string): bigint | number | undefined {
  const wanted = decimal(text);
  if (wanted === undefined) return undefined;
  if (/^\s*[+-]?\d+\s*$/.test(text)) {
    const integer = BigInt(text);
    if (BigInt.asIntN(64, integer) === integer) return integer;
  }
  const real = Number(text);
  return decimal(showReal(real)) === wanted ? real : undefined;
}

/** Whether a stored value is what the user typed, apart from the way a number or bytes are written. */
export function isSameValue(typed: string, shown: string | null): boolean {
  if (typed === shown) return true;
  if (shown === null) return false;
  const wanted = decimal(typed);
  if (wanted !== undefined) return wanted === decimal(shown);
  return parseBlob(typed) !== undefined && typed.toLowerCase() === shown;
}

export interface ColumnType {
  dataType: string;
  /** Whether the column converts what it stores, as `integer` and `text` do and `blob` does not. */
  converts: boolean;
}

/** Follows the affinity rules of https://sqlite.org/datatype3.html. */
export function convertsValues(dataType: string, strict: boolean): boolean {
  if (!dataType || (strict && /^any$/i.test(dataType))) return false;
  return /int|char|clob|text/i.test(dataType) || !/blob/i.test(dataType);
}

/**
 * The value to store for a typed text. An edited cell keeps its type where the text allows it: a number
 * stays a number, `x'…'` stays bytes and text stays text. In an empty or new cell the column decides;
 * one that does not convert takes the number or the bytes that show as this text, or else the text.
 */
export function toCell(text: string | null, column: ColumnType, current: Cell = null): Cell {
  if (text === null || typeof current === 'string') return text;
  if (current instanceof Uint8Array) return parseBlob(text) ?? text;
  // The keywords of SQL are numbers, so a boolean column holds 1 and 0.
  if (/^bool/i.test(column.dataType) && /^(?:true|false)$/i.test(text)) {
    return /^true$/i.test(text) ? 1n : 0n;
  }
  const number = parseNumber(text);
  if (current !== null) {
    if (number === undefined) return text;
    const real = Number(number);
    return typeof current === 'number' && isSameValue(text, showReal(real)) ? real : number;
  }
  if (column.converts) return text;
  return number !== undefined && showCell(number) === text ? number : (parseBlob(text) ?? text);
}

/**
 * Selects columns so that nothing is lost: node:sqlite replaces characters that are not valid, and
 * older versions end a text at its first NUL. Read the rows with {@link readExact}.
 */
export function exactColumns(names: string[]): string {
  return names
    .map((name, index) => {
      const column = quoteIdent(name, 'sqlite');
      return (
        `case typeof(${column}) when 'text' then cast(${column} as blob) end as lattice_t${index}, ` +
        `case typeof(${column}) when 'text' then null else ${column} end as lattice_v${index}`
      );
    })
    .join(', ');
}

export function readExact(row: object, decoder: TextDecoder): Cell[] {
  const values = Object.values(row) as Cell[];
  const cells: Cell[] = [];
  for (let index = 0; index < values.length; index += 2) {
    const text = values[index] as Uint8Array | null;
    cells.push(text === null ? values[index + 1]! : decodeText(text, decoder));
  }
  return cells;
}

function decodeText(bytes: Uint8Array, decoder: TextDecoder): string | RawText {
  try {
    return decoder.decode(bytes);
  } catch {
    return new RawText(bytes);
  }
}

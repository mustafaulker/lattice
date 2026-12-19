import { isNumericType } from './db';

export type SqlDialect = 'postgres' | 'sqlite';

export interface SqlStatement {
  text: string;
  start: number;
  end: number;
  /** Offset just after the terminating semicolon (or end of input). */
  terminatorEnd: number;
}

/**
 * Splits a script into statements. Strings, quoted names, comments and the bodies of triggers and
 * stored routines may hold semicolons: cutting there would run a part of a body on its own.
 */
export function splitSqlStatements(sql: string, dialect: SqlDialect = 'postgres'): SqlStatement[] {
  const statements: SqlStatement[] = [];
  let start = 0;
  let index = 0;
  let parentheses = 0;
  let body = new BodyTracker();

  const finish = (end: number, terminatorEnd: number): void => {
    const text = sql.slice(start, end).trim();
    if (text && !isCommentOnly(text, dialect)) {
      statements.push({ text, start: firstNonSpace(sql, start, end), end, terminatorEnd });
    }
    start = index = terminatorEnd;
    parentheses = 0;
    body = new BodyTracker();
  };

  while (index < sql.length) {
    const skipped = skipQuoted(sql, index, dialect);
    if (skipped > index) {
      index = skipped;
      continue;
    }
    const word = /[A-Za-z_]/.test(sql[index]!) ? /^[\w$]+/.exec(sql.slice(index, index + 200))![0] : '';
    if (word) {
      index += word.length;
      body.read(word.toLowerCase());
      continue;
    }
    const ch = sql[index++];
    // `create rule … do (a; b)` holds statements in parentheses.
    if (ch === '(') parentheses++;
    else if (ch === ')') parentheses = Math.max(0, parentheses - 1);
    else if (ch === ';' && parentheses === 0 && !body.isOpen) finish(index - 1, index);
  }
  finish(sql.length, sql.length);
  return statements;
}

export function statementAtOffset(
  sql: string,
  offset: number,
  dialect: SqlDialect = 'postgres',
): SqlStatement | null {
  const statements = splitSqlStatements(sql, dialect);
  if (statements.length === 0) return null;
  // Right after a semicolon the cursor still belongs to the statement it ends.
  return (
    statements.find((statement) => offset <= statement.terminatorEnd) ?? statements[statements.length - 1]!
  );
}

const ROUTINES = new Set(['trigger', 'procedure', 'function']);
const OTHER_OBJECTS = new Set(['table', 'view', 'index', 'type', 'schema', 'database', 'user', 'role']);

/** Follows `begin … end` in the statement that creates a trigger or a stored routine. */
class BodyTracker {
  private first = '';
  private object = '';
  private depth = 0;

  get isOpen(): boolean {
    return this.depth > 0;
  }

  read(word: string): void {
    this.first ||= word;
    if (this.first !== 'create') return;
    if (!this.object && (ROUTINES.has(word) || OTHER_OBJECTS.has(word))) this.object = word;
    if (!ROUTINES.has(this.object)) return;
    if (word === 'begin' || word === 'case') this.depth++;
    else if (word === 'end') this.depth = Math.max(0, this.depth - 1);
  }
}

/** The statement without the comments in front of it. */
export function stripLeadingComments(sql: string, dialect: SqlDialect = 'postgres'): string {
  let index = 0;
  for (;;) {
    while (index < sql.length && /\s/.test(sql[index]!)) index++;
    const end = skipComment(sql, index, dialect);
    if (end === index) return sql.slice(index);
    index = end;
  }
}

/**
 * Whether a statement only returns rows, so it can be read page by page. A `with` that writes is
 * left out: its changes would stay uncommitted until the last page was read.
 */
export function returnsRows(sql: string, dialect: SqlDialect = 'postgres'): boolean {
  const text = stripLeadingComments(sql, dialect).replace(/^[(\s]+/, '');
  if (/^(?:select|with)\b/i.test(text)) return !/\b(?:into|insert|update|delete|merge)\b/i.test(text);
  return /^(?:table|values)\b/i.test(text);
}

/**
 * Hides passwords, for the stored history. The placeholder is not valid SQL on purpose: running the
 * entry again must fail instead of setting a wrong password.
 */
export function redactPasswords(sql: string): string {
  // `password '…'` of roles and options, with every way to quote a text.
  const literal =
    /(\bpassword(?:\s|\/\*[^]*?\*\/|--.*\n)*)(?:E'(?:[^'\\]|''|\\[^])*'|(?:U&)?'(?:[^']|'')*'|\$(\w*)\$[^]*?\$\2\$)/gi;
  return redactAddresses(sql.replace(literal, '$1<hidden>'));
}

/** Hides passwords in the connection strings of `dblink`, subscriptions and the like. */
function redactAddresses(sql: string): string {
  let result = '';
  for (let index = 0; index < sql.length;) {
    const end = skipQuoted(sql, index, 'postgres');
    if (end === index) {
      result += sql[index++];
      continue;
    }
    const text = sql.slice(index, end);
    const tag = /^\$\w*\$/.exec(text)?.[0];
    if (tag && text.length >= 2 * tag.length && text.endsWith(tag)) {
      result += tag + redactAddresses(text.slice(tag.length, -tag.length)) + tag;
    } else if (text[0] === "'") {
      result += text
        .replace(/(\bpassword\s*=\s*)(?:''(?:[^'\\]|\\.)*''|[^\s']+)/gi, '$1<hidden>')
        .replace(/(:\/\/[^\s:/@']*:)[^\s@']+(?=@)/g, '$1<hidden>');
    } else result += text;
    index = end;
  }
  return result;
}

export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export function qualifiedName(schema: string, name: string): string {
  return `${quoteIdent(schema)}.${quoteIdent(name)}`;
}

/** The offset after the comment, string or quoted name at `index`, or `index` when there is none. */
function skipQuoted(sql: string, index: number, dialect: SqlDialect): number {
  const comment = skipComment(sql, index, dialect);
  if (comment > index) return comment;
  const ch = sql[index];
  if (ch === "'") return skipUntil(sql, index, "'", isEscapeString(sql, index, dialect));
  if (ch === '"') return skipUntil(sql, index, '"', false);
  if (ch === '`' && dialect === 'sqlite') return skipUntil(sql, index, '`', false);
  if (ch === '[' && dialect === 'sqlite') {
    const end = sql.indexOf(']', index);
    return end === -1 ? sql.length : end + 1;
  }
  if (ch === '$' && dialect === 'postgres') return skipDollarQuote(sql, index);
  return index;
}

function skipComment(sql: string, index: number, dialect: SqlDialect): number {
  if (sql.startsWith('--', index)) {
    const end = sql.indexOf('\n', index);
    return end === -1 ? sql.length : end;
  }
  if (!sql.startsWith('/*', index)) return index;
  let depth = 1;
  let i = index + 2;
  while (i < sql.length && depth > 0) {
    if (sql.startsWith('*/', i)) {
      depth--;
      i += 2;
    } else if (dialect === 'postgres' && sql.startsWith('/*', i)) {
      depth++;
      i += 2;
    } else i++;
  }
  return i;
}

/** Skips to the closing quote; a doubled quote, and a backslash where it escapes, belong to the text. */
function skipUntil(sql: string, index: number, quote: string, backslash: boolean): number {
  let i = index + 1;
  while (i < sql.length) {
    if (backslash && sql[i] === '\\') i += 2;
    else if (sql[i] !== quote) i++;
    else if (sql[i + 1] === quote) i += 2;
    else return i + 1;
  }
  return sql.length;
}

function skipDollarQuote(sql: string, index: number): number {
  // In `a$b$` the dollar signs belong to the name.
  if (index > 0 && /[\w$]/.test(sql[index - 1]!)) return index;
  const tag = /^\$(?:[A-Za-z_]\w*)?\$/.exec(sql.slice(index, index + 100))?.[0];
  if (!tag) return index;
  const end = sql.indexOf(tag, index + tag.length);
  return end === -1 ? sql.length : end + tag.length;
}

/** `E'…'` knows backslash escapes, a plain PostgreSQL string does not. */
function isEscapeString(sql: string, index: number, dialect: SqlDialect): boolean {
  return dialect === 'postgres' && /(?:^|[^\w$])e$/i.test(sql.slice(Math.max(0, index - 2), index));
}

function firstNonSpace(sql: string, from: number, to: number): number {
  let i = from;
  while (i < to && /\s/.test(sql[i]!)) i++;
  return i;
}

function isCommentOnly(text: string, dialect: SqlDialect): boolean {
  return stripLeadingComments(text, dialect) === '';
}

/** Puts the values in place of `$1` or `?`, to show a statement; never to run one. */
export function inlineParameters(sql: string, params: (string | null)[]): string {
  let result = '';
  let next = 0;
  for (let index = 0; index < sql.length;) {
    const quoted = skipQuoted(sql, index, 'sqlite');
    if (quoted > index) {
      result += sql.slice(index, quoted);
      index = quoted;
      continue;
    }
    const marker = /^(?:\$(\d+)|\?(\d*))/.exec(sql.slice(index, index + 8));
    if (!marker) {
      result += sql[index++];
      continue;
    }
    const number = marker[1] || marker[2];
    const value = params[number ? Number(number) - 1 : next++] ?? null;
    result += value === null ? 'NULL' : `'${value.replace(/'/g, "''")}'`;
    index += marker[0].length;
  }
  return result;
}

/** INSERT statements for a result set; identifiers are quoted, values literal. */
export function insertStatements(
  columns: { name: string; dataType?: string }[],
  rows: (string | null)[][],
  table = ['exported_values'],
): string {
  const target = table.map(quoteIdent).join('.');
  const names = columns.map((column) => quoteIdent(column.name)).join(', ');
  const numbers = columns.map((column) => isNumericType(column.dataType));
  const binary = columns.map((column) => /blob/i.test(column.dataType ?? ''));
  const statements = rows.map((row) => {
    const values = row.map((value, index) => {
      if (value === null) return 'NULL';
      if (numbers[index] && /^-?\d+(\.\d+)?$/.test(value)) return value;
      // SQLite shows bytes as a literal it can read back.
      if (binary[index] && /^x'(?:[0-9a-f]{2})*'$/i.test(value)) return value;
      return `'${value.replace(/'/g, "''")}'`;
    });
    return `INSERT INTO ${target} (${names}) VALUES (${values.join(', ')});`;
  });
  return statements.join('\n');
}

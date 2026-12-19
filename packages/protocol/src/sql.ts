import { isNumericType } from './db';

/** `sqlpp` is SQL++, the query language of Couchbase. */
export type SqlDialect = 'postgres' | 'mysql' | 'sqlite' | 'sqlpp';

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
  let delimiter = ';';
  let start = 0;
  let index = 0;
  let body = new BodyTracker();

  const finish = (end: number, terminatorEnd: number): void => {
    const text = sql.slice(start, end).trim();
    if (text && !isCommentOnly(text, dialect)) {
      statements.push({ text, start: firstNonSpace(sql, start, end), end, terminatorEnd });
    }
    start = index = terminatorEnd;
    body = new BodyTracker();
  };

  while (index < sql.length) {
    const skipped = skipQuoted(sql, index, dialect);
    if (skipped > index) {
      index = skipped;
      continue;
    }
    if (dialect === 'mysql' && body.isEmpty) {
      // A command of the mysql client, not of the server; scripts with routines depend on it.
      const command = /^delimiter[ \t]+(\S+)[^\n]*(?:\n|$)/i.exec(sql.slice(index, index + 200));
      if (command) {
        delimiter = command[1]!;
        start = index += command[0].length;
        continue;
      }
    }
    const word = /[A-Za-z_]/.test(sql[index]!) ? /^[\w$]+/.exec(sql.slice(index, index + 200))![0] : '';
    if (word) {
      index += word.length;
      body.read(word.toLowerCase(), () => /^\s*(\w*)/.exec(sql.slice(index, index + 50))![1]!.toLowerCase());
      continue;
    }
    if (sql.startsWith(delimiter, index) && (delimiter !== ';' || !body.isOpen)) {
      finish(index, index + delimiter.length);
      continue;
    }
    index++;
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

const ROUTINES = new Set(['trigger', 'procedure', 'function', 'event']);
const OTHER_OBJECTS = new Set(['table', 'view', 'index', 'type', 'schema', 'database', 'user', 'role']);

/** Follows `begin … end` in the statement that creates a trigger or a stored routine. */
class BodyTracker {
  private first = '';
  private object = '';
  private depth = 0;

  get isEmpty(): boolean {
    return this.first === '';
  }

  get isOpen(): boolean {
    return this.depth > 0;
  }

  read(word: string, next: () => string): void {
    this.first ||= word;
    if (this.first !== 'create') return;
    if (!this.object && (ROUTINES.has(word) || OTHER_OBJECTS.has(word))) this.object = word;
    if (!ROUTINES.has(this.object)) return;
    if (word === 'begin' || word === 'case') this.depth++;
    // `end if` and `end loop` close blocks that are not counted.
    else if (word === 'end' && !/^(?:if|loop|while|repeat|for)$/.test(next())) {
      this.depth = Math.max(0, this.depth - 1);
    }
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
 * Hides the password of a role or server statement, for the stored history. The placeholder is not
 * valid SQL on purpose: running the entry again must fail instead of setting a wrong password.
 */
export function redactPasswords(sql: string): string {
  return splitSqlStatements(sql).reduceRight((text, statement) => {
    if (
      !/^(?:create|alter)\s+(?:user|role|group|server|foreign|subscription)\b/i.test(
        stripLeadingComments(statement.text),
      )
    )
      return text;
    const redacted = text
      .slice(statement.start, statement.end)
      .replace(/(\bpassword\s+)E?'(?:[^'\\]|''|\\.)*'/gi, '$1<hidden>')
      .replace(/(\bpassword\s*=\s*)[^\s']+/gi, '$1<hidden>');
    return text.slice(0, statement.start) + redacted + text.slice(statement.end);
  }, sql);
}

export function quoteIdent(name: string, dialect: SqlDialect = 'postgres'): string {
  return dialect === 'mysql' || dialect === 'sqlpp'
    ? `\`${name.replace(/`/g, '``')}\``
    : `"${name.replace(/"/g, '""')}"`;
}

export function qualifiedName(schema: string, name: string, dialect: SqlDialect = 'postgres'): string {
  return `${quoteIdent(schema, dialect)}.${quoteIdent(name, dialect)}`;
}

/** The offset after the comment, string or quoted name at `index`, or `index` when there is none. */
function skipQuoted(sql: string, index: number, dialect: SqlDialect): number {
  const comment = skipComment(sql, index, dialect);
  if (comment > index) return comment;
  const ch = sql[index];
  const escapes = dialect === 'mysql' || dialect === 'sqlpp';
  if (ch === "'") {
    return skipUntil(sql, index, "'", escapes || isEscapeString(sql, index, dialect));
  }
  if (ch === '"') return skipUntil(sql, index, '"', escapes);
  if (ch === '`' && dialect !== 'postgres') return skipUntil(sql, index, '`', false);
  if (ch === '[' && dialect === 'sqlite') {
    const end = sql.indexOf(']', index);
    return end === -1 ? sql.length : end + 1;
  }
  if (ch === '$' && dialect === 'postgres') return skipDollarQuote(sql, index);
  return index;
}

function skipComment(sql: string, index: number, dialect: SqlDialect): number {
  const isLine =
    (dialect === 'mysql' && sql[index] === '#') ||
    (sql.startsWith('--', index) &&
      (dialect !== 'mysql' || /^(?:\s|$)/.test(sql.slice(index + 2, index + 3))));
  if (isLine) {
    const end = sql.indexOf('\n', index);
    return end === -1 ? sql.length : end;
  }
  if (!sql.startsWith('/*', index)) return index;
  // MySQL runs what stands in /*! … */.
  if (dialect === 'mysql' && sql[index + 2] === '!') return index;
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

/** INSERT statements for a result set; identifiers are quoted, values literal. */
export function insertStatements(
  columns: { name: string; dataType?: string }[],
  rows: (string | null)[][],
  table = ['exported_values'],
  dialect: SqlDialect = 'postgres',
): string {
  const target = table.map((part) => quoteIdent(part, dialect)).join('.');
  const names = columns.map((column) => quoteIdent(column.name, dialect)).join(', ');
  const numbers = columns.map((column) => isNumericType(column.dataType));
  const binary = columns.map((column) => /blob|binary/i.test(column.dataType ?? ''));
  const statements = rows.map((row) => {
    const values = row.map((value, index) => {
      if (value === null) return 'NULL';
      if (numbers[index] && /^-?\d+(\.\d+)?$/.test(value)) return value;
      // Both engines show bytes as a literal they can read back.
      if (binary[index] && /^(?:0x(?:[0-9a-f]{2})+|x'(?:[0-9a-f]{2})*')$/i.test(value)) return value;
      const text = dialect === 'mysql' ? value.replace(/\\/g, '\\\\') : value;
      return `'${text.replace(/'/g, "''")}'`;
    });
    return `INSERT INTO ${target} (${names}) VALUES (${values.join(', ')});`;
  });
  return statements.join('\n');
}

import { isNumericType } from './db';

export interface SqlStatement {
  text: string;
  start: number;
  end: number;
  /** Offset just after the terminating semicolon (or end of input). */
  terminatorEnd: number;
}

/**
 * Splits a PostgreSQL script into statements. Handles single-quoted strings (including
 * E'' backslash escapes), double-quoted identifiers, dollar-quoted bodies, line comments
 * and nested block comments, so semicolons inside function bodies and literals are ignored.
 */
export function splitSqlStatements(sql: string): SqlStatement[] {
  const statements: SqlStatement[] = [];
  let start = 0;
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i]!;

    if (ch === '-' && sql[i + 1] === '-') {
      i += 2;
      while (i < sql.length && sql[i] !== '\n') i++;
      continue;
    }

    if (ch === '/' && sql[i + 1] === '*') {
      i = skipBlockComment(sql, i);
      continue;
    }

    if (ch === "'") {
      i = skipSingleQuoted(sql, i);
      continue;
    }

    if (ch === '"') {
      i = skipDoubleQuoted(sql, i);
      continue;
    }

    if (ch === '$') {
      const end = tryDollarQuote(sql, i);
      if (end !== -1) {
        i = end;
        continue;
      }
    }

    if (ch === ';') {
      const text = sql.slice(start, i).trim();
      if (text && !isCommentOnly(text)) {
        statements.push({
          text: stripTrailingSemicolon(text),
          start: firstNonSpace(sql, start, i),
          end: i,
          terminatorEnd: i + 1,
        });
      }
      i++;
      start = i;
      continue;
    }

    i++;
  }

  const tail = sql.slice(start).trim();
  if (tail && !isCommentOnly(tail)) {
    statements.push({
      text: stripTrailingSemicolon(tail),
      start: firstNonSpace(sql, start, sql.length),
      end: sql.length,
      terminatorEnd: sql.length,
    });
  }

  return statements;
}

export function statementAtOffset(sql: string, offset: number): SqlStatement | null {
  const statements = splitSqlStatements(sql);
  if (statements.length === 0) return null;
  // Right after a semicolon the cursor still belongs to the statement it ends.
  return (
    statements.find((statement) => offset <= statement.terminatorEnd) ?? statements[statements.length - 1]!
  );
}

/** The statement without the comments in front of it. */
export function stripLeadingComments(sql: string): string {
  return sql.replace(/^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/, '');
}

/**
 * Whether a statement only returns rows, so it can be read page by page. A `with` that writes is
 * left out: its changes would stay uncommitted until the last page was read.
 */
export function returnsRows(sql: string): boolean {
  const text = stripLeadingComments(sql).replace(/^[(\s]+/, '');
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

export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export function qualifiedName(schema: string, name: string): string {
  return `${quoteIdent(schema)}.${quoteIdent(name)}`;
}

function skipSingleQuoted(sql: string, start: number): number {
  let i = start + 1;
  const escapeString = isEscapeStringPrefix(sql, start);
  while (i < sql.length) {
    const ch = sql[i]!;
    if (escapeString && ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === "'") {
      if (sql[i + 1] === "'") {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return i;
}

function skipDoubleQuoted(sql: string, start: number): number {
  let i = start + 1;
  while (i < sql.length) {
    if (sql[i] === '"') {
      if (sql[i + 1] === '"') {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return i;
}

function skipBlockComment(sql: string, start: number): number {
  let depth = 1;
  let i = start + 2;
  while (i < sql.length && depth > 0) {
    if (sql[i] === '/' && sql[i + 1] === '*') {
      depth++;
      i += 2;
    } else if (sql[i] === '*' && sql[i + 1] === '/') {
      depth--;
      i += 2;
    } else {
      i++;
    }
  }
  return i;
}

function tryDollarQuote(sql: string, start: number): number {
  const match = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(start));
  if (!match) return -1;
  const tag = match[0];
  const contentStart = start + tag.length;
  const end = sql.indexOf(tag, contentStart);
  return end === -1 ? sql.length : end + tag.length;
}

function isEscapeStringPrefix(sql: string, quotePos: number): boolean {
  if (quotePos === 0) return false;
  const prev = sql[quotePos - 1]!;
  if (prev !== 'E' && prev !== 'e') return false;
  if (quotePos < 2) return true;
  return !/[A-Za-z0-9_$]/.test(sql[quotePos - 2]!);
}

function firstNonSpace(sql: string, from: number, to: number): number {
  let i = from;
  while (i < to && /\s/.test(sql[i]!)) i++;
  return i;
}

function stripTrailingSemicolon(text: string): string {
  return text.replace(/;\s*$/, '').trim();
}

function isCommentOnly(text: string): boolean {
  let i = 0;
  let hasCode = false;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '-' && text[i + 1] === '-') {
      i += 2;
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i = skipBlockComment(text, i);
      continue;
    }
    if (!/\s/.test(ch)) hasCode = true;
    i++;
  }
  return !hasCode;
}

/** INSERT statements for a result set; identifiers are quoted, values literal. */
export function insertStatements(
  columns: { name: string; dataType?: string }[],
  rows: (string | null)[][],
  table = 'exported_values',
): string {
  const target = table.split('.').map(quoteIdent).join('.');
  const names = columns.map((column) => quoteIdent(column.name)).join(', ');
  const numbers = columns.map((column) => isNumericType(column.dataType));
  const statements = rows.map((row) => {
    const values = row.map((value, index) => {
      if (value === null) return 'NULL';
      if (numbers[index] && /^-?\d+(\.\d+)?$/.test(value)) return value;
      return `'${value.replace(/'/g, "''")}'`;
    });
    return `INSERT INTO ${target} (${names}) VALUES (${values.join(', ')});`;
  });
  return statements.join('\n');
}

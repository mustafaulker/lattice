import { describe, expect, it } from 'vitest';
import { quoteIdent, redactPasswords, returnsRows, splitSqlStatements, statementAtOffset } from './sql';

describe('splitSqlStatements', () => {
  it('splits simple statements and trims the terminator', () => {
    const result = splitSqlStatements('SELECT 1;\nSELECT 2;\n');
    expect(result).toHaveLength(2);
    expect(result[0]!.text).toBe('SELECT 1');
    expect(result[1]!.text).toBe('SELECT 2');
  });

  it('ignores semicolons in strings, identifiers and comments', () => {
    const sql = `SELECT 'a;b' AS "x;y"; -- a ; comment
SELECT 2 /* block ; comment */;`;
    const result = splitSqlStatements(sql);
    expect(result.map((s) => s.text)).toEqual([
      `SELECT 'a;b' AS "x;y"`,
      '-- a ; comment\nSELECT 2 /* block ; comment */',
    ]);
  });

  it('handles escaped quotes in standard and E strings', () => {
    const result = splitSqlStatements(`SELECT 'it''s; ok'; SELECT E'a\\';b'; SELECT 3;`);
    expect(result).toHaveLength(3);
    expect(result[1]!.text).toBe(`SELECT E'a\\';b'`);
  });

  it('keeps dollar-quoted function bodies intact', () => {
    const sql = `CREATE FUNCTION f() RETURNS void AS $$
BEGIN
  RAISE NOTICE ';';
END;
$$ LANGUAGE plpgsql;
SELECT 1;`;
    const result = splitSqlStatements(sql);
    expect(result).toHaveLength(2);
    expect(result[0]!.text).toContain("RAISE NOTICE ';';");
    expect(result[0]!.text).toContain('$$ LANGUAGE plpgsql');
  });

  it('supports nested block comments', () => {
    const result = splitSqlStatements('/* outer /* inner ; */ still ; */ SELECT 1; -- tail');
    expect(result).toHaveLength(1);
    expect(result[0]!.text).toContain('SELECT 1');
  });

  it('never cuts the body of a trigger or routine', () => {
    const trigger =
      "CREATE TRIGGER t AFTER DELETE ON a BEGIN DELETE FROM b WHERE id = CASE WHEN old.id > 0 THEN old.id ELSE 'x;y' END; DELETE FROM c; END";
    for (const dialect of ['sqlite', 'mysql', 'postgres'] as const) {
      const result = splitSqlStatements(`${trigger};\nselect 1;`, dialect);
      expect(result.map((item) => item.text)).toEqual([trigger, 'select 1']);
    }
    const routine = 'create definer=`root`@`%` procedure p() begin if 1 then delete from a; end if; end';
    expect(splitSqlStatements(`delimiter //\n${routine} //\ndelimiter ;\nselect 1;`, 'mysql')).toMatchObject([
      { text: routine },
      { text: 'select 1' },
    ]);
    expect(splitSqlStatements('create table event (begin date); drop table x;', 'mysql')).toHaveLength(2);
  });

  it('reads strings and comments the way each database does', () => {
    const texts = (sql: string, dialect: 'mysql' | 'sqlite') =>
      splitSqlStatements(sql, dialect).map((item) => item.text);
    expect(texts("select 'a\\'; delete from t; -- '", 'mysql')).toHaveLength(1);
    expect(texts("select 'a\\'; delete from t;", 'sqlite')).toHaveLength(2);
    expect(texts('select 1 # ; no\n; select `a;b`; select 5--1', 'mysql')).toHaveLength(3);
    expect(texts('select [a;b] from t; select 2', 'sqlite')).toHaveLength(2);
    expect(texts('/*!40101 SET NAMES utf8 */;', 'mysql')).toHaveLength(1);
  });

  it('drops comment-only fragments and returns offsets', () => {
    const sql = '-- only a comment\nSELECT 42; -- trailing';
    const result = splitSqlStatements(sql);
    expect(result).toHaveLength(1);
    expect(result[0]!.start).toBe(0);
    expect(result[0]!.end).toBe(sql.indexOf(';'));
  });
});

describe('statementAtOffset', () => {
  it('finds the statement containing the cursor', () => {
    const sql = 'SELECT 1;\n\nSELECT 2;\nSELECT 3;';
    expect(statementAtOffset(sql, 3)!.text).toBe('SELECT 1');
    expect(statementAtOffset(sql, sql.indexOf('SELECT 2'))!.text).toBe('SELECT 2');
    expect(statementAtOffset(sql, sql.length)!.text).toBe('SELECT 3');
  });

  it('keeps the statement when the cursor sits right after its semicolon', () => {
    const sql = 'select * from a;\ndelete from t;';
    expect(statementAtOffset(sql, sql.indexOf(';') + 1)!.text).toBe('select * from a');
    expect(statementAtOffset(sql, sql.indexOf('delete'))!.text).toBe('delete from t');
  });
});

describe('returnsRows', () => {
  it('accepts queries behind comments and parentheses', () => {
    for (const sql of [
      'select 1',
      '-- all\nselect 1',
      '/* a */ (select 1)',
      'with a as (select 1) table a',
      'table t',
      'values (1)',
    ])
      expect(returnsRows(sql), sql).toBe(true);
  });

  it('rejects statements that write', () => {
    for (const sql of [
      'delete from t',
      'with d as (delete from t returning *) select * from d',
      'select * into b from a',
      'explain select 1',
    ])
      expect(returnsRows(sql), sql).toBe(false);
  });
});

describe('redactPasswords', () => {
  it('hides passwords of role and server statements only', () => {
    expect(redactPasswords("select 1; alter role app with password 'it''s';")).toBe(
      'select 1; alter role app with password <hidden>;',
    );
    expect(redactPasswords("create subscription s connection 'host=a password=pw dbname=b'")).toBe(
      "create subscription s connection 'host=a password=<hidden> dbname=b'",
    );
    const plain = "update users set password = 'x' where id = 1";
    expect(redactPasswords(plain)).toBe(plain);
  });
});

describe('quoteIdent', () => {
  it('quotes and escapes identifiers', () => {
    expect(quoteIdent('public')).toBe('"public"');
    expect(quoteIdent('weird"name')).toBe('"weird""name"');
  });
});

import { describe, expect, it } from 'vitest';
import { insertStatements } from './sql';

describe('insertStatements', () => {
  it('quotes identifiers and literals', () => {
    const sql = insertStatements(
      [
        { name: 'id', dataType: 'integer' },
        { name: 'na"me', dataType: 'text' },
      ],
      [
        [null, "O'Brien"],
        ['42', 'x'],
      ],
      ['public', 'customers'],
    );
    expect(sql).toBe(
      'INSERT INTO "public"."customers" ("id", "na""me") VALUES (NULL, \'O\'\'Brien\');\n' +
        'INSERT INTO "public"."customers" ("id", "na""me") VALUES (42, \'x\');',
    );
  });

  it('keeps leading zeros in text columns but not numeric ones', () => {
    const sql = insertStatements(
      [
        { name: 'zip', dataType: 'text' },
        { name: 'amount', dataType: 'numeric(10,2)' },
      ],
      [['007', '12.50']],
    );
    expect(sql).toContain("VALUES ('007', 12.50)");
  });
});

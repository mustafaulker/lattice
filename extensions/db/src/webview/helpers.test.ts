import { describe, expect, it } from 'vitest';
import { buildKeyTree } from './keyTree';
import { splitRedisCommand } from './redisCommand';
import { applyTextEdit } from './textEdit';

describe('splitRedisCommand', () => {
  it('keeps empty arguments, quotes and escapes', () => {
    expect(splitRedisCommand('MSET a "" b \'\'')).toEqual(['MSET', 'a', '', 'b', '']);
    expect(splitRedisCommand('  SET  k "a \\"b\\" \\n\\x41"  ')).toEqual(['SET', 'k', 'a "b" \nA']);
    expect(splitRedisCommand("SET k 'it\\'s \\n' C:\\dir")).toEqual(['SET', 'k', "it's \\n", 'C:\\dir']);
    expect(splitRedisCommand('')).toEqual([]);
  });

  it('refuses a line it would send differently', () => {
    expect(() => splitRedisCommand('SET k "open')).toThrow(/closing/);
    expect(() => splitRedisCommand('SET k "a"b')).toThrow(/space/);
    expect(() => splitRedisCommand('SET k "\\xff"')).toThrow(/raw byte/);
  });
});

describe('applyTextEdit', () => {
  const edit = (original: string, change: (shown: string) => string) =>
    applyTextEdit(original, change(original.replace(/\r\n?/g, '\n')));

  it('keeps the line endings a text field does not show', () => {
    expect(edit('a\r\nb\r\nc', (text) => text)).toBe('a\r\nb\r\nc');
    expect(edit('a\r\nb\r\nc', (text) => text.replace('b', 'B\nnew'))).toBe('a\r\nB\r\nnew\r\nc');
    expect(edit('a\r\nb\nc\rd', (text) => `${text}!`)).toBe('a\r\nb\nc\rd!');
    expect(edit('a\r\nb', () => '')).toBe('');
    expect(edit('a\nb', (text) => `${text}\n`)).toBe('a\nb\n');
  });
});

describe('buildKeyTree', () => {
  const tree = (...keys: string[]) =>
    buildKeyTree(
      keys.map((key) => ({ key, type: 'string', ttl: -1 })),
      ':',
    );

  it('lists keys without a separator', () => {
    const root = tree('plain', 'user:1', 'user:2');
    expect(root.keys.map((item) => item.key)).toEqual(['plain']);
    expect(root.folders).toMatchObject([{ path: 'user', count: 2 }]);
  });
});

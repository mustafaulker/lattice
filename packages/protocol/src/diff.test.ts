import { describe, expect, it } from 'vitest';
import { buildLinePatch, buildPatch, parseUnifiedDiff } from './diff';

const MODIFIED = `diff --git a/src/app.ts b/src/app.ts
index 1111111..2222222 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,5 +1,6 @@
 import { x } from './x';
 
-const a = 1;
+const a = 2;
+const b = 3;
 console.log(a);
 
@@ -20,3 +21,3 @@ function f() {
 a
-b
+c
`;

describe('parseUnifiedDiff', () => {
  it('parses a modified file with two hunks and line numbers', () => {
    const [file] = parseUnifiedDiff(MODIFIED);
    expect(file).toBeDefined();
    expect(file!.path).toBe('src/app.ts');
    expect(file!.status).toBe('modified');
    expect(file!.hunks).toHaveLength(2);
    const [first, second] = file!.hunks;
    expect(first!.lines.map((l) => l.kind)).toEqual([
      'context',
      'context',
      'del',
      'add',
      'add',
      'context',
      'context',
    ]);
    expect(first!.lines[0]).toMatchObject({ oldLine: 1, newLine: 1 });
    expect(first!.lines[3]).toMatchObject({ kind: 'add', text: 'const a = 2;', newLine: 3 });
    expect(first!.lines[3]!.oldLine).toBeUndefined();
    expect(second!.oldStart).toBe(20);
    expect(second!.newStart).toBe(21);
    expect(second!.section).toBe('function f() {');
  });

  it('rebuilds a patch from selected hunks only', () => {
    const [file] = parseUnifiedDiff(MODIFIED);
    const patch = buildPatch(file!, [file!.hunks[1]!.id]);
    expect(patch).toContain('@@ -20,3 +21,3 @@');
    expect(patch).not.toContain('@@ -1,5 +1,6 @@');
    expect(patch.startsWith('diff --git a/src/app.ts b/src/app.ts\n')).toBe(true);
    expect(patch.endsWith('+c\n')).toBe(true);
  });

  it('detects added, deleted, renamed, binary and mode-only entries', () => {
    const raw = `diff --git a/new.txt b/new.txt
new file mode 100644
index 0000000..e69de29
--- /dev/null
+++ b/new.txt
@@ -0,0 +1,2 @@
+hello
+world
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
index e69de29..0000000
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
diff --git a/old-name.ts b/new-name.ts
similarity index 100%
rename from old-name.ts
rename to new-name.ts
diff --git a/logo.png b/logo.png
new file mode 100644
index 0000000..1111111
Binary files /dev/null and b/logo.png differ
diff --git a/script.sh b/script.sh
old mode 100644
new mode 100755
`;
    const files = parseUnifiedDiff(raw);
    expect(files.map((f) => f.status)).toEqual(['added', 'deleted', 'renamed', 'added', 'type-changed']);
    expect(files[0]!.isNew).toBe(true);
    expect(files[1]!.isDeleted).toBe(true);
    expect(files[2]!.oldPath).toBe('old-name.ts');
    expect(files[2]!.newPath).toBe('new-name.ts');
    expect(files[3]!.binary).toBe(true);
    expect(files[4]!.modeOnly).toBe(true);
  });

  it('parses quoted paths', () => {
    const raw = `diff --git "a/a b.txt" "b/a b.txt"
index 111..222 100644
--- "a/a b.txt"
+++ "b/a b.txt"
@@ -1 +1 @@
-old
+new
`;
    const [file] = parseUnifiedDiff(raw);
    expect(file!.oldPath).toBe('a b.txt');
    expect(file!.newPath).toBe('a b.txt');
  });
});

describe('hunk ids', () => {
  it('change with the content of the hunk', () => {
    const [before] = parseUnifiedDiff(MODIFIED);
    const [after] = parseUnifiedDiff(MODIFIED.replace('const b = 3;', 'const b = 4;'));
    expect(after!.hunks[0]!.id).not.toBe(before!.hunks[0]!.id);
    expect(after!.hunks[1]!.id).toBe(before!.hunks[1]!.id);
  });
});

describe('buildLinePatch', () => {
  // Lines: 0 ` one`, 1 `-two`, 2 marker, 3 `+TWO`, 4 `+three`, 5 marker.
  const raw = `diff --git a/a.txt b/a.txt
index 1111111..2222222 100644
--- a/a.txt
+++ b/a.txt
@@ -1,2 +1,3 @@
 one
-two
\\ No newline at end of file
+TWO
+three
\\ No newline at end of file
`;
  const build = (lines: number[], direction: 'stage' | 'unstage') => {
    const [file] = parseUnifiedDiff(raw);
    const patch = buildLinePatch(file!, [{ hunkId: file!.hunks[0]!.id, lines }], direction);
    return patch.split('\n').slice(5, -1);
  };
  const marker = '\\ No newline at end of file';

  it('gives a kept last line its newline when a line is added after it', () => {
    expect(build([4], 'stage')).toEqual([' one', '-two', marker, '+two', '+three', marker]);
  });

  it('leaves out the changes that the patched side does not have', () => {
    expect(build([1], 'stage')).toEqual([' one', '-two', marker]);
    expect(build([3], 'unstage')).toEqual([' one', '+TWO', ' three', marker]);
    expect(build([1], 'unstage')).toEqual([' one', '-two', ' TWO', ' three', marker]);
  });

  it('returns nothing for an unknown hunk or a context line', () => {
    const [file] = parseUnifiedDiff(raw);
    expect(buildLinePatch(file!, [{ hunkId: 'h0:1:1', lines: [1] }])).toBe('');
    expect(build([0], 'stage')).toEqual([]);
  });
});

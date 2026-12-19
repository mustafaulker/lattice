export type DiffStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'type-changed';

export interface DiffLine {
  kind: 'context' | 'add' | 'del' | 'meta';
  text: string;
  oldLine?: number;
  newLine?: number;
}

export interface DiffHunk {
  /** Position plus a content hash, so an id from an out-of-date diff matches nothing. */
  id: string;
  /** The raw `@@ -a,b +c,d @@` header line. */
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  section: string;
  lines: DiffLine[];
  /** Original hunk content lines including their +/-/space prefixes. */
  raw: string[];
}

export interface FileDiff {
  oldPath: string | null;
  newPath: string | null;
  path: string;
  status: DiffStatus;
  binary: boolean;
  isNew: boolean;
  isDeleted: boolean;
  isRename: boolean;
  /** Raw file header (everything before the first hunk), without a trailing newline. */
  patchPrefix: string;
  header: string[];
  hunks: DiffHunk[];
  modeOnly: boolean;
}

interface MutableDiff {
  header: string[];
  oldPath: string | null;
  newPath: string | null;
  status: DiffStatus;
  binary: boolean;
  isNew: boolean;
  isDeleted: boolean;
  isRename: boolean;
  modeOnly: boolean;
  hunks: DiffHunk[];
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/s;

export function parseUnifiedDiff(raw: string): FileDiff[] {
  if (!raw.trim()) return [];
  const lines = raw.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();

  const files: FileDiff[] = [];
  let current: MutableDiff | null = null;
  let hunk: DiffHunk | null = null;
  let hunkIndex = 0;

  const finish = () => {
    if (!current) return;
    let status = current.status;
    if (current.isNew) status = 'added';
    else if (current.isDeleted) status = 'deleted';
    else if (current.isRename) status = 'renamed';
    else if (current.modeOnly && current.hunks.length === 0) status = 'type-changed';
    const header = current.header.filter((l) => !l.startsWith('@@'));
    files.push({
      oldPath: current.oldPath,
      newPath: current.newPath,
      path: current.newPath ?? current.oldPath ?? '',
      status,
      binary: current.binary,
      isNew: current.isNew,
      isDeleted: current.isDeleted,
      isRename: current.isRename,
      patchPrefix: header.join('\n'),
      header,
      hunks: current.hunks,
      modeOnly: current.modeOnly && current.hunks.length === 0,
    });
    current = null;
    hunk = null;
  };

  const flushHunk = () => {
    if (current && hunk) {
      hunk.id += `:${hashLines(hunk.raw)}`;
      current.hunks.push(hunk);
    }
    hunk = null;
  };

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      flushHunk();
      finish();
      hunkIndex = 0;
      const fallback = splitDiffGitLine(line);
      current = {
        header: [line],
        oldPath: fallback[0],
        newPath: fallback[1],
        status: 'modified',
        binary: false,
        isNew: false,
        isDeleted: false,
        isRename: false,
        modeOnly: false,
        hunks: [],
      };
      continue;
    }
    if (!current) continue;

    if (line.startsWith('@@')) {
      flushHunk();
      const match = HUNK_RE.exec(line);
      if (!match) continue;
      const oldStart = Number(match[1]);
      const oldLines = match[2] === undefined ? 1 : Number(match[2]);
      const newStart = Number(match[3]);
      const newLines = match[4] === undefined ? 1 : Number(match[4]);
      hunk = {
        id: `h${hunkIndex++}:${oldStart}:${newStart}`,
        header: line,
        oldStart,
        oldLines,
        newStart,
        newLines,
        section: (match[5] ?? '').trim(),
        lines: [],
        raw: [],
      };
      continue;
    }

    if (hunk) {
      if (line.startsWith('\\') || line.startsWith(' ') || line.startsWith('+') || line.startsWith('-')) {
        hunk.raw.push(line);
        if (line.startsWith('\\')) {
          hunk.lines.push({ kind: 'meta', text: line.slice(1).trim() });
        } else {
          const prefix = line[0] ?? ' ';
          const text = line.slice(1);
          if (prefix === '+') {
            hunk.lines.push({ kind: 'add', text });
          } else if (prefix === '-') {
            hunk.lines.push({ kind: 'del', text });
          } else {
            hunk.lines.push({ kind: 'context', text });
          }
        }
        continue;
      }
      if (line === '') {
        hunk.raw.push(' ');
        hunk.lines.push({ kind: 'context', text: '' });
        continue;
      }
      // Anything else ends the hunk (typically the next file header or a mode-only entry).
      flushHunk();
    }

    current.header.push(line);

    if (line.startsWith('new file mode')) {
      current.isNew = true;
      current.status = 'added';
      current.oldPath = null;
    } else if (line.startsWith('deleted file mode')) {
      current.isDeleted = true;
      current.status = 'deleted';
      current.newPath = null;
    } else if (line.startsWith('old mode ') || line.startsWith('new mode ')) {
      current.modeOnly = true;
    } else if (line.startsWith('rename from ')) {
      current.isRename = true;
      current.oldPath = unquotePath(line.slice('rename from '.length).trim());
      current.status = 'renamed';
    } else if (line.startsWith('rename to ')) {
      current.isRename = true;
      current.newPath = unquotePath(line.slice('rename to '.length).trim());
      current.status = 'renamed';
    } else if (line.startsWith('copy from ')) {
      current.status = 'copied';
      current.oldPath = unquotePath(line.slice('copy from '.length).trim());
    } else if (line.startsWith('copy to ')) {
      current.status = 'copied';
      current.newPath = unquotePath(line.slice('copy to '.length).trim());
    } else if (line.startsWith('--- ')) {
      const p = parseFileHeaderPath(line.slice(4));
      if (p === null) {
        current.oldPath = null;
        current.isNew = true;
        current.status = 'added';
      } else if (!current.isNew) {
        current.oldPath = p;
      }
    } else if (line.startsWith('+++ ')) {
      const p = parseFileHeaderPath(line.slice(4));
      if (p === null) {
        current.newPath = null;
        current.isDeleted = true;
        current.status = 'deleted';
      } else {
        current.newPath = p;
      }
    } else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
      current.binary = true;
    }

    if (
      current.oldPath &&
      current.newPath &&
      current.oldPath !== current.newPath &&
      !current.isRename &&
      !current.isNew &&
      !current.isDeleted
    ) {
      current.status = 'renamed';
    }
  }

  flushHunk();
  finish();

  for (const file of files) assignLineNumbers(file);
  return files;
}

export function buildPatch(file: FileDiff, hunkIds: Iterable<string>): string {
  if (file.binary) return '';
  const wanted = new Set(hunkIds);
  const selected = file.hunks.filter((h) => wanted.has(h.id));
  if (selected.length === 0) {
    return file.patchPrefix && (file.modeOnly || file.isRename) ? `${file.patchPrefix}\n` : '';
  }
  const parts = [file.patchPrefix];
  for (const h of selected) parts.push(h.header, ...h.raw);
  return `${parts.join('\n')}\n`;
}

/** FNV-1a. This package also runs in the webview, which has no Node crypto. */
function hashLines(lines: string[]): string {
  let hash = 0x811c9dc5;
  for (const line of lines) {
    for (let i = 0; i < line.length; i++) hash = Math.imul(hash ^ line.charCodeAt(i), 0x01000193);
    hash = Math.imul(hash ^ 10, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/** A line of a partial patch and the sides it exists on. */
interface PatchLine {
  text: string;
  old: boolean;
  new: boolean;
  /** Last line of a file that has no final newline. */
  noNewline: boolean;
}

/**
 * Patch for a subset of lines inside a hunk. Unselected changes are written the
 * way the patched side already has them: staging patches the old side, so an
 * unselected deletion stays as context and an unselected addition is left out;
 * unstaging and discarding patch the new side, so it is the other way round.
 */
export function buildLinePatch(
  file: FileDiff,
  selection: Array<{ hunkId: string; lines: number[] }>,
  direction: 'stage' | 'unstage' = 'stage',
): string {
  if (file.binary) return '';
  const picked = new Map(selection.map((item) => [item.hunkId, new Set(item.lines)]));
  // The kind of change the patched side already contains.
  const patchedKind = direction === 'stage' ? 'del' : 'add';
  const parts: string[] = [file.patchPrefix];
  let hasChanges = false;

  for (const hunk of file.hunks) {
    const chosen = picked.get(hunk.id);
    if (!chosen || chosen.size === 0) continue;
    const lines: PatchLine[] = [];
    hunk.lines.forEach((line, index) => {
      if (line.kind === 'meta') return;
      const selected = line.kind !== 'context' && chosen.has(index);
      if (!selected && line.kind !== 'context' && line.kind !== patchedKind) return;
      lines.push({
        text: line.text,
        old: !selected || line.kind === 'del',
        new: !selected || line.kind === 'add',
        noNewline: hunk.lines[index + 1]?.kind === 'meta',
      });
    });
    if (!lines.some((line) => line.old !== line.new)) continue;
    hasChanges = true;
    const section = hunk.section ? ` ${hunk.section}` : '';
    const oldCount = lines.filter((line) => line.old).length;
    const newCount = lines.filter((line) => line.new).length;
    parts.push(
      `@@ -${hunk.oldStart},${oldCount} +${hunk.newStart},${newCount} @@${section}`,
      ...formatPatchLines(lines),
    );
  }

  return hasChanges ? `${parts.join('\n')}\n` : '';
}

/** Writes patch lines with their `\ No newline` markers, which are only valid on a side's last line. */
function formatPatchLines(lines: PatchLine[]): string[] {
  const lastOld = lines.reduce((last, line, index) => (line.old ? index : last), -1);
  const lastNew = lines.reduce((last, line, index) => (line.new ? index : last), -1);
  const marker = '\\ No newline at end of file';
  return lines.flatMap((line, index) => {
    const oldMarker = line.noNewline && index === lastOld ? [marker] : [];
    const newMarker = line.noNewline && index === lastNew ? [marker] : [];
    if (line.old && line.new && oldMarker.length === newMarker.length) {
      return [` ${line.text}`, ...oldMarker];
    }
    // A kept line that gains or loses its newline has to be rewritten.
    return [
      ...(line.old ? [`-${line.text}`, ...oldMarker] : []),
      ...(line.new ? [`+${line.text}`, ...newMarker] : []),
    ];
  });
}

function assignLineNumbers(file: FileDiff): void {
  for (const hunk of file.hunks) {
    let oldLine = hunk.oldStart;
    let newLine = hunk.newStart;
    for (const line of hunk.lines) {
      if (line.kind === 'context') {
        line.oldLine = oldLine++;
        line.newLine = newLine++;
      } else if (line.kind === 'del') {
        line.oldLine = oldLine++;
      } else if (line.kind === 'add') {
        line.newLine = newLine++;
      }
    }
  }
}

function splitDiffGitLine(line: string): [string | null, string | null] {
  const rest = line.slice('diff --git '.length);
  // Quoted paths are unambiguous; unquoted paths may contain spaces, so fall back to the
  // ---/+++ headers for those (they are always present for content changes).
  if (rest.startsWith('"')) {
    const match = /^("(?:[^"\\]|\\.)*")\s+("(?:[^"\\]|\\.)*")$/.exec(rest);
    if (match) {
      return [stripPrefix(unquotePath(match[1]!)), stripPrefix(unquotePath(match[2]!))];
    }
  }
  const marker = rest.indexOf(' b/');
  if (marker === -1) return [null, null];
  return [stripPrefix(unquotePath(rest.slice(0, marker))), stripPrefix(unquotePath(rest.slice(marker + 1)))];
}

function parseFileHeaderPath(value: string): string | null {
  const pathPart = value.split('\t')[0] ?? value;
  const trimmed = pathPart.trim();
  if (trimmed === '/dev/null') return null;
  return stripPrefix(unquotePath(trimmed));
}

function stripPrefix(p: string): string {
  if (p.startsWith('a/') || p.startsWith('b/')) return p.slice(2);
  return p;
}

export function unquotePath(value: string): string {
  if (value.length < 2 || !value.startsWith('"') || !value.endsWith('"')) return value;
  const inner = value.slice(1, -1);
  let out = '';
  const bytes: number[] = [];
  const flush = () => {
    if (bytes.length > 0) {
      out += new TextDecoder().decode(new Uint8Array(bytes));
      bytes.length = 0;
    }
  };
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (ch !== '\\') {
      flush();
      out += ch;
      continue;
    }
    const next = inner[++i];
    if (next === undefined) break;
    if (next === 'n') {
      flush();
      out += '\n';
    } else if (next === 't') {
      flush();
      out += '\t';
    } else if (next === 'r') {
      flush();
      out += '\r';
    } else if (next === '\\' || next === '"') {
      flush();
      out += next;
    } else if (/[0-7]/.test(next)) {
      let oct = next;
      for (let k = 0; k < 2; k++) {
        const c = inner[i + 1];
        if (c !== undefined && /[0-7]/.test(c)) {
          oct += c;
          i++;
        }
      }
      bytes.push(parseInt(oct, 8));
    } else {
      flush();
      out += next;
    }
  }
  flush();
  return out;
}

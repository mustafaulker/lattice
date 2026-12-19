export interface KeyEntry {
  key: string;
  type: string;
  ttl: number;
}

export interface RedisKeyNode {
  /** Last separator segment, the label this node shows. */
  name: string;
  /** Full prefix path, the key for the expanded set. */
  path: string;
  folders: RedisKeyNode[];
  /** Keys that end exactly at this prefix. */
  keys: KeyEntry[];
  count: number;
}

/** Splits keys on the separator into folders. The root itself holds the keys without a separator. */
export function buildKeyTree(keys: KeyEntry[], separator: string): RedisKeyNode {
  const root: RedisKeyNode = { name: '', path: '', folders: [], keys: [], count: 0 };
  const folders = new Map<string, RedisKeyNode>();
  for (const entry of keys) {
    const parts = separator ? entry.key.split(separator) : [entry.key];
    let node = root;
    node.count += 1;
    for (let index = 0; index < parts.length - 1; index += 1) {
      const name = parts[index]!;
      const path = parts.slice(0, index + 1).join(separator);
      let next = folders.get(path);
      if (!next) {
        next = { name, path, folders: [], keys: [], count: 0 };
        folders.set(path, next);
        node.folders.push(next);
      }
      next.count += 1;
      node = next;
    }
    node.keys.push(entry);
  }
  const sort = (node: RedisKeyNode): void => {
    node.folders.sort((a, b) => a.name.localeCompare(b.name));
    node.keys.sort((a, b) => a.key.localeCompare(b.key));
    node.folders.forEach(sort);
  };
  sort(root);
  return root;
}

export type KeyRow =
  | { kind: 'folder'; depth: number; node: RedisKeyNode; open: boolean }
  | { kind: 'key'; depth: number; entry: KeyEntry; label: string };

/** The rows a tree shows: folders first, and what is inside the open ones. */
export function visibleRows(
  root: RedisKeyNode,
  separator: string,
  isOpen: (path: string) => boolean,
): KeyRow[] {
  const rows: KeyRow[] = [];
  const walk = (node: RedisKeyNode, depth: number): void => {
    for (const folder of node.folders) {
      const open = isOpen(folder.path);
      rows.push({ kind: 'folder', depth, node: folder, open });
      if (open) walk(folder, depth + 1);
    }
    for (const entry of node.keys) {
      const label = entry.key.slice(depth > 0 ? node.path.length + separator.length : 0);
      rows.push({ kind: 'key', depth, entry, label });
    }
  };
  walk(root, 0);
  return rows;
}

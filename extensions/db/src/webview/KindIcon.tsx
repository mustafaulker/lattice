import type { DbKind } from '@lattice/protocol';
import { Icon, type IconName } from '@lattice/ui/core';

export const KIND_ICONS: Record<DbKind, IconName> = {
  postgres: 'database',
  sqlite: 'file-database',
  redis: 'layers',
};

/** The sign of a database kind in its own colour. */
export function KindIcon({ kind, size = 14 }: { kind: DbKind; size?: number }) {
  return <Icon name={KIND_ICONS[kind]} size={size} className={`db-kind-${kind}`} />;
}

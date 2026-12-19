import { useEffect, useRef, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';

/** A long list of rows with one height; only the visible ones are drawn. */
export function VirtualList<T>({
  items,
  rowHeight,
  rowKey,
  renderRow,
  className,
  footer,
}: {
  items: T[];
  rowHeight: number;
  rowKey: (item: T) => string;
  renderRow: (item: T) => ReactNode;
  className?: string;
  /** Scrolls along below the rows. */
  footer?: ReactNode;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 12,
  });
  useEffect(() => virtualizer.measure(), [rowHeight, virtualizer]);

  return (
    <div className={className} ref={scrollRef}>
      <div style={{ position: 'relative', height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((row) => (
          <div
            key={rowKey(items[row.index]!)}
            style={{
              position: 'absolute',
              insetInline: 0,
              height: rowHeight,
              transform: `translateY(${row.start}px)`,
            }}
          >
            {renderRow(items[row.index]!)}
          </div>
        ))}
      </div>
      {footer}
    </div>
  );
}

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon';
import { ContextMenu, type MenuEntry } from './ContextMenu';
import { platformShortcut } from '../tooltip';

export interface TabItem {
  id: string;
  label: ReactNode;
  icon?: IconName;
  closable?: boolean;
  badge?: string;
  title?: string;
}

export function Tabs({
  tabs,
  activeId,
  onSelect,
  onClose,
  trailing,
  showPlus,
  onPlus,
}: {
  tabs: TabItem[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onClose?: (id: string) => void;
  trailing?: ReactNode;
  showPlus?: boolean;
  onPlus?: () => void;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);

  // Keep the active tab in view when the strip overflows.
  useEffect(() => {
    const strip = stripRef.current;
    const active = strip?.querySelector<HTMLElement>('.lat-tab.active');
    if (!strip || !active) return;
    const outer = strip.getBoundingClientRect();
    const inner = active.getBoundingClientRect();
    if (inner.left < outer.left) strip.scrollLeft -= outer.left - inner.left + 8;
    else if (inner.right > outer.right) strip.scrollLeft += inner.right - outer.right + 8;
  }, [activeId]);

  return (
    <div className="lat-tabstrip" role="tablist" ref={stripRef}>
      {tabs.map((tab) => (
        <div
          key={tab.id}
          role="tab"
          aria-selected={tab.id === activeId}
          className={`lat-tab ${tab.id === activeId ? 'active' : ''}`}
          title={tab.title}
          onClick={() => onSelect(tab.id)}
          onContextMenu={(event) => {
            if (!onClose) return;
            event.preventDefault();
            setMenu({ x: event.clientX, y: event.clientY, id: tab.id });
          }}
          onAuxClick={(event) => {
            if (event.button === 1 && tab.closable) onClose?.(tab.id);
          }}
        >
          {tab.icon && <Icon name={tab.icon} size={13} />}
          <span className="name">{tab.label}</span>
          {tab.badge && <span className="badge">{tab.badge}</span>}
          {tab.closable && (
            <span
              className="x"
              role="button"
              aria-label="Close tab"
              title="Close tab"
              aria-keyshortcuts={platformShortcut('Mod+W')}
              tabIndex={0}
              onClick={(event) => {
                event.stopPropagation();
                onClose?.(tab.id);
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                event.stopPropagation();
                onClose?.(tab.id);
              }}
            >
              <Icon name="close" size={10} />
            </span>
          )}
        </div>
      ))}
      {showPlus && (
        <button type="button" className="plus" onClick={onPlus} title="New tab" aria-label="New tab">
          <Icon name="plus" size={14} />
        </button>
      )}
      <div className="trailing">{trailing}</div>
      {menu && onClose && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          entries={tabContextEntries(tabs, menu.id, onClose)}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

export function tabContextEntries(
  tabs: Array<{ id: string; closable?: boolean }>,
  id: string,
  close: (id: string) => void,
): MenuEntry[] {
  const target = tabs.find((tab) => tab.id === id);
  const index = tabs.findIndex((tab) => tab.id === id);
  const closable = tabs.filter((tab) => tab.closable);
  const others = closable.filter((tab) => tab.id !== id);
  const toTheRight = tabs.slice(index + 1).filter((tab) => tab.closable);
  const closeAll = (targets: Array<{ id: string }>) => {
    for (const tab of targets) close(tab.id);
  };

  return [
    {
      label: 'Close',
      icon: 'close',
      disabled: !target?.closable,
      onSelect: () => close(id),
    },
    {
      label: 'Close Others',
      icon: 'close',
      disabled: others.length === 0,
      onSelect: () => closeAll(others),
    },
    {
      label: 'Close to the Right',
      icon: 'chevron-right',
      disabled: toTheRight.length === 0,
      onSelect: () => closeAll(toTheRight),
    },
    {
      label: 'Close All',
      icon: 'close',
      disabled: closable.length === 0,
      onSelect: () => closeAll(closable),
    },
  ];
}

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from './Icon';

export type MenuEntry =
  | { separator: true }
  | {
      separator?: false;
      label: string;
      icon?: IconName;
      shortcut?: string;
      danger?: boolean;
      disabled?: boolean;
      onSelect: () => void;
      children?: never;
    }
  | {
      separator?: false;
      label: string;
      icon?: IconName;
      danger?: boolean;
      disabled?: boolean;
      shortcut?: string;
      /** Rendered in a submenu that opens to the right of the entry. */
      children: MenuEntry[];
      onSelect?: never;
    };

export type ContextMenuCloseReason = 'select' | 'escape' | 'pointer' | 'blur';

export function ContextMenu({
  x,
  y,
  entries,
  onClose,
}: {
  x: number;
  y: number;
  entries: MenuEntry[];
  /** `reason` lets a caller restore focus only when the keyboard closed it. */
  onClose: (reason?: ContextMenuCloseReason) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLDivElement | null>>([]);
  const subRefs = useRef<Array<HTMLDivElement | null>>([]);
  const [active, setActive] = useState(-1);
  const [openSub, setOpenSub] = useState<number | null>(null);
  const [subActive, setSubActive] = useState(-1);
  const [position, setPosition] = useState({ left: x, top: y });
  const [subStyle, setSubStyle] = useState({ flip: false, shiftY: 0 });
  const submenuRef = useRef<HTMLDivElement>(null);

  const enabledIndexes = entries
    .map((entry, index) => (entry.separator || entry.disabled ? -1 : index))
    .filter((index) => index >= 0);

  const focusItem = (index: number | undefined) => {
    if (index === undefined) return;
    setActive(index);
    itemRefs.current[index]?.focus();
  };

  const select = (entry: MenuEntry | undefined): boolean => {
    if (!entry || entry.separator || entry.disabled) return false;
    if (entry.children) {
      openSubmenu(entries.indexOf(entry));
      return false;
    }
    if (!entry.onSelect) return false;
    onClose('select');
    entry.onSelect();
    return true;
  };

  const subEntries = (index: number | null): MenuEntry[] => {
    if (index === null) return [];
    const entry = entries[index];
    return entry && !entry.separator && entry.children ? entry.children : [];
  };

  const subEnabled = (index: number | null): number[] =>
    subEntries(index)
      .map((entry, item) => (entry.separator || entry.disabled ? -1 : item))
      .filter((item) => item >= 0);

  const focusSub = (index: number) => {
    setSubActive(index);
    subRefs.current[index]?.focus();
  };

  const openSubmenu = (index: number, focusFirst = false) => {
    setOpenSub(index);
    setSubActive(-1);
    if (!focusFirst) return;
    const first = subEnabled(index)[0];
    if (first !== undefined) requestAnimationFrame(() => focusSub(first));
  };

  useLayoutEffect(() => {
    ref.current?.focus();
    setActive(enabledIndexes[0] ?? -1);
    // oxlint-disable-next-line react/exhaustive-deps -- only when the menu opens
  }, []);

  useLayoutEffect(() => {
    const rect = ref.current?.getBoundingClientRect();
    if (!rect) return;
    const left = Math.max(6, Math.min(x, window.innerWidth - rect.width - 6));
    setPosition({ left, top: Math.min(y, window.innerHeight - rect.height - 6) });
  }, [x, y]);

  // The submenu is measured once it exists: flip it left near the right edge and
  // lift it when its bottom would pass the window.
  useLayoutEffect(() => {
    if (openSub === null) return;
    const submenu = submenuRef.current?.getBoundingClientRect();
    const parent = itemRefs.current[openSub]?.getBoundingClientRect();
    if (!submenu || !parent) return;
    const flip = parent.right + submenu.width > window.innerWidth - 6;
    const overflow = parent.top + submenu.height - (window.innerHeight - 6);
    setSubStyle({ flip, shiftY: overflow > 0 ? -overflow : 0 });
  }, [openSub]);

  useEffect(() => {
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent) {
        if (event.key === 'Escape') onClose('escape');
        return;
      }
      if (ref.current && event.target instanceof Node && ref.current.contains(event.target)) return;
      onClose('pointer');
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', close, true);
    const blur = () => onClose('blur');
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', close, true);
      window.removeEventListener('blur', blur);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={ref}
      className="lat-menu"
      style={{ left: position.left, top: position.top }}
      role="menu"
      tabIndex={-1}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        const sub = subEnabled(openSub);
        if (openSub !== null && sub.length > 0 && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
          event.preventDefault();
          const current = sub.indexOf(subActive);
          const step = event.key === 'ArrowDown' ? 1 : -1;
          focusSub(sub[(current + step + sub.length) % sub.length]!);
          return;
        }
        if (openSub !== null && event.key === 'ArrowLeft') {
          event.preventDefault();
          // Focus has to come back to the parent item, or the keys stop working.
          itemRefs.current[openSub]?.focus();
          setOpenSub(null);
          return;
        }
        if (openSub !== null && sub.length > 0 && (event.key === 'Home' || event.key === 'End')) {
          event.preventDefault();
          if (sub.length === 0) return;
          focusSub(event.key === 'Home' ? sub[0]! : sub[sub.length - 1]!);
          return;
        }
        if (openSub !== null && sub.length > 0 && (event.key === 'Enter' || event.key === ' ')) {
          const entry = subEntries(openSub)[subActive];
          if (!entry) {
            // Focus is still on the parent: step into the submenu first.
            const first = sub[0];
            if (first !== undefined) focusSub(first);
            event.preventDefault();
            return;
          }
          if (select(entry) || (!entry.separator && entry.children)) event.preventDefault();
          return;
        }
        if (event.key === 'ArrowRight' && openSub === null) {
          const entry = entries[active];
          if (entry && !entry.separator && entry.children?.length && !entry.disabled) {
            event.preventDefault();
            openSubmenu(active, true);
            return;
          }
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          if (enabledIndexes.length === 0) return;
          const current = enabledIndexes.indexOf(active);
          if (current === -1) {
            focusItem(enabledIndexes[0]);
            return;
          }
          const step = event.key === 'ArrowDown' ? 1 : -1;
          focusItem(enabledIndexes[(current + step + enabledIndexes.length) % enabledIndexes.length]);
        } else if ((event.key === 'Home' || event.key === 'End') && openSub === null) {
          event.preventDefault();
          focusItem(event.key === 'Home' ? enabledIndexes[0] : enabledIndexes[enabledIndexes.length - 1]);
        } else if ((event.key === 'Enter' || event.key === ' ') && select(entries[active])) {
          event.preventDefault();
        }
      }}
    >
      {entries.map((entry, index) =>
        entry.separator ? (
          <div key={index} className="lat-menu-sep" />
        ) : (
          <div
            key={index}
            ref={(element) => {
              itemRefs.current[index] = element;
            }}
            role="menuitem"
            tabIndex={-1}
            aria-disabled={entry.disabled}
            aria-haspopup={entry.children ? 'menu' : undefined}
            aria-expanded={entry.children ? openSub === index : undefined}
            className={`lat-menu-item ${entry.disabled ? 'disabled' : ''} ${entry.danger ? 'danger' : ''} ${
              active === index ? 'focused' : ''
            } ${entry.children ? 'submenu' : ''}`}
            onMouseEnter={() => {
              setActive(index);
              if (entry.children && !entry.disabled) openSubmenu(index);
              else setOpenSub(null);
            }}
            onClick={() => {
              if (entry.disabled) return;
              if (entry.children) {
                if (openSub === index) setOpenSub(null);
                else openSubmenu(index);
                return;
              }
              select(entry);
            }}
          >
            {entry.icon ? <Icon name={entry.icon} size={13} /> : <span style={{ width: 13 }} />}
            <span>{entry.label}</span>
            {entry.shortcut && <span className="shortcut">{entry.shortcut}</span>}
            {entry.children?.length ? (
              <Icon name="chevron-right" size={11} className="submenu-arrow" />
            ) : null}
            {entry.children?.length && !entry.disabled && openSub === index && (
              <div
                ref={submenuRef}
                className={`lat-menu lat-submenu ${subStyle.flip ? 'flip' : ''}`}
                style={{ transform: `translateY(${subStyle.shiftY}px)` }}
                role="menu"
              >
                {entry.children.map((child, childIndex) =>
                  child.separator ? (
                    <div key={childIndex} className="lat-menu-sep" />
                  ) : (
                    <div
                      key={childIndex}
                      ref={(element) => {
                        subRefs.current[childIndex] = element;
                      }}
                      role="menuitem"
                      tabIndex={-1}
                      aria-disabled={child.disabled}
                      className={`lat-menu-item ${child.disabled ? 'disabled' : ''} ${
                        child.danger ? 'danger' : ''
                      } ${subActive === childIndex ? 'focused' : ''}`}
                      onMouseEnter={() => setSubActive(childIndex)}
                      onClick={(event) => {
                        event.stopPropagation();
                        if (child.children) return;
                        select(child);
                      }}
                    >
                      {child.icon ? <Icon name={child.icon} size={13} /> : <span style={{ width: 13 }} />}
                      <span>{child.label}</span>
                    </div>
                  ),
                )}
              </div>
            )}
          </div>
        ),
      )}
    </div>,
    document.body,
  );
}

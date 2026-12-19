import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { ContextMenu, type MenuEntry } from '@lattice/ui/core';

const ROW = '[data-row]';

function rowsOf(list: HTMLElement): HTMLElement[] {
  return [...list.querySelectorAll<HTMLElement>(ROW)];
}

/**
 * Keyboard use of a list whose rows carry a unique `data-row`. Up, Down, Home
 * and End move between rows, Left and Right reach the buttons inside one, Enter
 * opens it, Space ticks it and the menu key opens its context menu.
 */
export function useRowList() {
  const ref = useRef<HTMLDivElement>(null);
  /** Rows around the focused one, nearest first; null while the focus is elsewhere. */
  const neighbours = useRef<string[] | null>(null);

  // A focused row can leave the list (its file was staged); move on to the next one.
  useEffect(() => {
    if (!neighbours.current || document.activeElement !== document.body || !ref.current) return;
    const rows = new Map(rowsOf(ref.current).map((row) => [row.dataset.row, row]));
    const key = neighbours.current.find((item) => rows.has(item));
    if (key !== undefined) rows.get(key)!.focus();
  });

  const onFocus = useCallback((event: FocusEvent<HTMLElement>) => {
    const row = event.target.closest<HTMLElement>(ROW);
    if (!row) return;
    const keys = rowsOf(event.currentTarget).map((item) => item.dataset.row!);
    const index = keys.indexOf(row.dataset.row!);
    neighbours.current = [...keys.slice(index), ...keys.slice(0, index).reverse()];
  }, []);
  const onBlur = useCallback(() => {
    neighbours.current = null;
  }, []);

  return { ref, onFocus, onBlur, onKeyDown: onRowKeyDown };
}

function onRowKeyDown(event: KeyboardEvent<HTMLElement>): void {
  const target = event.target as HTMLElement;
  const row = target.closest<HTMLElement>(ROW);
  if (!row || event.metaKey || event.ctrlKey || event.altKey) return;
  const rows = rowsOf(event.currentTarget);
  const stops = [row, ...row.querySelectorAll<HTMLElement>('button')];
  const step = (list: HTMLElement[], from: HTMLElement, by: number) => list[list.indexOf(from) + by]?.focus();

  if (event.key === 'ArrowDown') step(rows, row, 1);
  else if (event.key === 'ArrowUp') step(rows, row, -1);
  else if (event.key === 'Home') rows[0]?.focus();
  else if (event.key === 'End') rows[rows.length - 1]?.focus();
  else if (event.key === 'ArrowRight') step(stops, target, 1);
  else if (event.key === 'ArrowLeft') step(stops, target, -1);
  else if (isMenuKey(event)) openMenuAt(row);
  else if (target !== row || row instanceof HTMLButtonElement) return;
  else if (event.key === 'Enter') row.click();
  else if (event.key === ' ') (row.querySelector<HTMLElement>('[role="checkbox"]') ?? row).click();
  else return;
  event.preventDefault();
}

export function isMenuKey(event: { key: string; shiftKey: boolean }): boolean {
  return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');
}

/** Opens an element's own context menu below it, as a right click would. */
export function openMenuAt(element: Element): void {
  const box = element.getBoundingClientRect();
  element.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: box.left + 24,
      clientY: box.bottom,
    }),
  );
}

/** Checkbox of a list row. It is reached with the arrow keys, so it is no tab stop of its own. */
export function RowCheckbox({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      className={`lat-check ${checked ? 'on' : ''}`}
      role="checkbox"
      tabIndex={-1}
      aria-checked={checked}
      aria-label={label}
      onClick={onChange}
    />
  );
}

type MenuEvent = Pick<ReactMouseEvent, 'type' | 'clientX' | 'clientY' | 'currentTarget' | 'preventDefault'>;

/** A context menu that returns the focus to where it was opened from when the keyboard closes it. */
export function useMenu(): { menu: ReactNode; openMenu: (event: MenuEvent, entries: MenuEntry[]) => void } {
  const [state, setState] = useState<{ x: number; y: number; entries: MenuEntry[] } | null>(null);
  const origin = useRef<Element | null>(null);
  const openMenu = useCallback((event: MenuEvent, entries: MenuEntry[]) => {
    event.preventDefault();
    origin.current = document.activeElement;
    // Below a button, and at the pointer for a right click; the menu key has no pointer position.
    const isPointer = event.type === 'contextmenu' && (event.clientX || event.clientY);
    const box = isPointer ? null : event.currentTarget.getBoundingClientRect();
    setState({ x: box?.left ?? event.clientX, y: box ? box.bottom + 4 : event.clientY, entries });
  }, []);
  const menu = state && (
    <ContextMenu
      x={state.x}
      y={state.y}
      entries={state.entries}
      onClose={(reason) => {
        setState(null);
        if ((reason === 'select' || reason === 'escape') && origin.current instanceof HTMLElement) {
          origin.current.focus();
        }
      }}
    />
  );
  return { menu, openMenu };
}

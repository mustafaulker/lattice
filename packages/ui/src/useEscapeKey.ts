import { useEffect, useRef } from 'react';

type Layer = { current: () => void };

/** Open layers, oldest first. One key press closes only the last one. */
const layers: Layer[] = [];

function onKey(event: KeyboardEvent): void {
  // A field inside the layer, such as an inline editor, may have used the key already.
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  const top = layers.at(-1);
  if (!top) return;
  event.preventDefault();
  top.current();
}

/** Calls `onEscape` for Escape while `active` is true and no newer layer is open. */
export function useEscapeKey(active: boolean, onEscape: () => void): void {
  const layer = useRef(onEscape);
  layer.current = onEscape;

  useEffect(() => {
    if (!active) return;
    if (layers.length === 0) window.addEventListener('keydown', onKey);
    layers.push(layer);
    return () => {
      layers.splice(layers.indexOf(layer), 1);
      if (layers.length === 0) window.removeEventListener('keydown', onKey);
    };
  }, [active]);
}

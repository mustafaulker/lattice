/**
 * One tooltip layer for the whole webview.
 *
 * Every control is described by its own `title` (or `data-tip` when the text
 * has to differ from the native attribute). The layer reads that text on hover
 * and renders a styled tooltip itself, so the hint appears in about half a
 * second instead of the browser's one-to-two. It follows the ARIA tooltip
 * pattern: a small delay, `role="tooltip"` linked through `aria-describedby`,
 * the trigger keeps focus, Escape dismisses, and the tooltip stays open while
 * the pointer is over the trigger.
 */
const POINTER_DELAY = 450;
const FOCUS_DELAY = 150;
const WARM_DELAY = 60;
/** Moving between controls this soon after one closed skips the full delay. */
const WARM_WINDOW = 500;
/** Gap between the tooltip and its trigger, and the smallest margin to a viewport edge. */
const GAP = 8;
const EDGE = 6;
/** Keeps the arrow inside the tooltip's rounded corners. */
const ARROW_INSET = 10;

/** A label that reads differently on macOS than on Windows and Linux. */
interface KeyLabel {
  mac: string;
  other: string;
}

/** Modifier tokens of an `aria-keyshortcuts` value. */
const MODIFIER_LABELS: Record<string, KeyLabel> = {
  meta: { mac: '⌘', other: 'Win' },
  cmd: { mac: '⌘', other: 'Win' },
  command: { mac: '⌘', other: 'Win' },
  ctrl: { mac: '⌃', other: 'Ctrl' },
  control: { mac: '⌃', other: 'Ctrl' },
  alt: { mac: '⌥', other: 'Alt' },
  option: { mac: '⌥', other: 'Alt' },
  shift: { mac: '⇧', other: 'Shift' },
};

/** Keys shown as a symbol instead of their upper-cased token. */
const KEY_LABELS: Record<string, string> = {
  enter: '↵',
  escape: 'esc',
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
};

interface ShownTooltip {
  target: HTMLElement;
  title: string | null;
}

let layer: HTMLDivElement | null = null;
let timer = 0;
let shown: ShownTooltip | null = null;
let lastHiddenAt = 0;
let installed = false;

/** Element that carries the description for a hovered or focused child. */
function triggerFor(node: EventTarget | null): HTMLElement | null {
  if (!(node instanceof Element)) return null;
  const element = node.closest<HTMLElement>('[data-tip], [title]');
  return element && !element.closest('.lat-tooltip') ? element : null;
}

/** Order in which macOS shows modifiers. */
const MAC_MODIFIER_ORDER = '⌃⌥⇧⌘';

function isMac(): boolean {
  return /Mac|iPhone|iPad/.test(navigator.userAgent);
}

/** An `aria-keyshortcuts` value with `Mod` resolved to Command on macOS and Ctrl elsewhere. */
export function platformShortcut(value: string): string {
  return value.replace(/\bMod\b/g, isMac() ? 'Meta' : 'Control');
}

/** Human-readable form of an `aria-keyshortcuts` value; `Mod` is allowed too. */
export function formatShortcut(value: string): string {
  const mac = isMac();
  const tokens = platformShortcut(value)
    .split('+')
    .map((token) => token.trim())
    .filter(Boolean);
  const keys: string[] = [];
  let key = '';
  for (const token of tokens) {
    const modifier = MODIFIER_LABELS[token.toLowerCase()];
    if (modifier) keys.push(mac ? modifier.mac : modifier.other);
    else key = KEY_LABELS[token.toLowerCase()] ?? token.toUpperCase();
  }
  if (mac) keys.sort((a, b) => MAC_MODIFIER_ORDER.indexOf(a) - MAC_MODIFIER_ORDER.indexOf(b));
  if (!key) return keys.join(mac ? '' : '+');
  return mac ? `${keys.join('')}${key}` : [...keys, key].join('+');
}

function layerNode(): HTMLDivElement {
  if (layer?.isConnected) return layer;
  const node = document.createElement('div');
  node.className = 'lat-tooltip';
  node.id = 'lat-tooltip';
  node.setAttribute('role', 'tooltip');
  node.setAttribute('aria-hidden', 'true');
  document.body.append(node);
  layer = node;
  return node;
}

function place(node: HTMLDivElement, target: HTMLElement): void {
  const rect = target.getBoundingClientRect();
  const box = node.getBoundingClientRect();
  let top = rect.top - box.height - GAP;
  let placement: 'top' | 'bottom' = 'top';
  if (top < EDGE) {
    top = rect.bottom + GAP;
    placement = 'bottom';
  }
  const center = rect.left + rect.width / 2;
  const left = Math.min(Math.max(EDGE, center - box.width / 2), window.innerWidth - box.width - EDGE);
  const arrow = Math.min(Math.max(ARROW_INSET, center - left), box.width - ARROW_INSET);
  node.dataset.placement = placement;
  node.style.setProperty('--lat-tip-arrow', `${Math.round(arrow)}px`);
  node.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
}

function show(target: HTMLElement): void {
  // The trigger may have been unmounted between the timer and now.
  if (!target.isConnected) return;
  // `data-tip` wins when the text has to differ from the native attribute.
  const text = (target.dataset.tip ?? target.getAttribute('title') ?? '').trim();
  if (!text) return;
  const node = layerNode();
  const shortcut = target.getAttribute('aria-keyshortcuts');
  node.textContent = text;
  if (shortcut) {
    const kbd = document.createElement('kbd');
    kbd.textContent = formatShortcut(shortcut);
    node.append(kbd);
  }
  // The native tooltip would otherwise pop up over ours a moment later.
  const title = target.getAttribute('title');
  if (title !== null) target.removeAttribute('title');
  const described = target.getAttribute('aria-describedby');
  // Remember what the element owned before we borrowed the attribute.
  target.dataset.tipDescribed = described ?? '';
  // Describing an element with its own accessible name makes screen readers
  // read the label twice, so an icon button keeps only aria-label.
  const named = target.getAttribute('aria-label')?.trim() === text;
  if (!named && !described?.split(' ').includes('lat-tooltip')) {
    target.setAttribute('aria-describedby', [described, 'lat-tooltip'].filter(Boolean).join(' '));
  }
  node.removeAttribute('aria-hidden');
  node.classList.add('on');
  place(node, target);
  shown = { target, title };
}

function hide(): void {
  if (!shown) return;
  const { target, title } = shown;
  // A tooltip may have replaced the node under the pointer; restore the text.
  if (title !== null && !target.hasAttribute('title')) target.setAttribute('title', title);
  const described = target.dataset.tipDescribed ?? '';
  delete target.dataset.tipDescribed;
  if (described) target.setAttribute('aria-describedby', described);
  else target.removeAttribute('aria-describedby');
  layer?.classList.remove('on');
  // Opacity alone keeps the node in the accessibility tree; hide it from there.
  layer?.setAttribute('aria-hidden', 'true');
  shown = null;
  lastHiddenAt = Date.now();
}

function schedule(target: HTMLElement, delay: number): void {
  cancel();
  timer = window.setTimeout(() => show(target), delay);
}

function cancel(): void {
  window.clearTimeout(timer);
  timer = 0;
}

/** Installs the layer once per webview. */
export function installTooltips(): void {
  if (installed) return;
  installed = true;

  /** Hides the tooltip once the pointer or the focus leaves its trigger. */
  const leave = (event: PointerEvent | FocusEvent) => {
    const target = shown?.target ?? triggerFor(event.target);
    if (!target) return;
    const next = event.relatedTarget;
    if (next instanceof Node && target.contains(next)) return;
    cancel();
    if (shown?.target === target) hide();
  };

  document.addEventListener(
    'pointerover',
    (event) => {
      const target = triggerFor(event.target);
      if (!target) {
        cancel();
        hide();
        return;
      }
      if (shown?.target === target) return;
      hide();
      // Once one tooltip was read, moving between controls reveals the next fast.
      schedule(target, Date.now() - lastHiddenAt < WARM_WINDOW ? WARM_DELAY : POINTER_DELAY);
    },
    true,
  );

  document.addEventListener('pointerout', leave, true);

  document.addEventListener(
    'focusin',
    (event) => {
      const target = triggerFor(event.target);
      if (!target) return;
      // A pointer click focuses a button too; only keyboard focus descends on a
      // control long enough to want its hint.
      if (!(event.target instanceof Element) || !event.target.matches(':focus-visible')) return;
      if (shown?.target === target) return;
      hide();
      schedule(target, FOCUS_DELAY);
    },
    true,
  );

  document.addEventListener('focusout', leave, true);

  // A trigger can leave the DOM without a pointerout; keep no tooltip behind.
  new MutationObserver(() => {
    if (shown && !shown.target.isConnected) hide();
  }).observe(document.body, { childList: true, subtree: true });

  const dismiss = () => {
    cancel();
    hide();
  };
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape') dismiss();
    },
    true,
  );
  document.addEventListener('pointerdown', dismiss, true);
  document.addEventListener('wheel', dismiss, { capture: true, passive: true });
  window.addEventListener('scroll', dismiss, { capture: true, passive: true });
  window.addEventListener('blur', dismiss);
}

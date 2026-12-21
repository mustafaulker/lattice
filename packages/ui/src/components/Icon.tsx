import type { ReactNode, SVGProps } from 'react';

const PATHS = {
  chart: (
    <>
      <path d="M2.5 13.5h11" />
      <path d="M4.5 11V7.5M8 11V3M11.5 11V5.5" strokeWidth="2" />
    </>
  ),
  schema: (
    <>
      <rect x="1.8" y="2.5" width="5" height="4" rx="1" />
      <rect x="9.2" y="9.5" width="5" height="4" rx="1" />
      <path d="M4.3 6.5v3a2 2 0 0 0 2 2h2.9" />
    </>
  ),
  activity: <path d="M1.8 8.5h3L6.6 3.6l3 9 1.7-4.1h2.9" />,
  summary: <path d="M11.8 5V3.2H4.2L8.4 8l-4.2 4.8h7.6V11" />,
  'file-database': (
    <>
      <path d="M3.2 13.8V2.2h6l3.6 3.6v8z" />
      <ellipse cx="8" cy="8" rx="2.4" ry="1" />
      <path d="M5.6 8v2.8c0 .6 1.1 1 2.4 1s2.4-.4 2.4-1V8" />
    </>
  ),
  import: (
    <>
      <path d="M8 2.2v7.3M5 6.8l3 3 3-3" />
      <path d="M2.5 10.5v3h11v-3" />
    </>
  ),
  shield: <path d="M8 1.9 13 4v3.8c0 3-2 5.2-5 6.3-3-1.1-5-3.3-5-6.3V4z" />,
  'chevron-right': <path d="M6 3.5 10.5 8 6 12.5" />,
  'chevron-down': <path d="M3.5 6 8 10.5 12.5 6" />,
  'chevron-up': <path d="M3.5 10 8 5.5 12.5 10" />,
  'chevron-left': <path d="M10 3.5 5.5 8 10 12.5" />,
  'git-branch': (
    <>
      <circle cx="4.2" cy="3.6" r="1.7" />
      <circle cx="4.2" cy="12.4" r="1.7" />
      <circle cx="11.8" cy="5.6" r="1.7" />
      <path d="M4.2 5.3v5.4M4.2 8.4h3.6c2.2 0 4-1.8 4-4V7" />
    </>
  ),
  columns: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.4" />
      <path d="M8 3v10" />
    </>
  ),
  'git-commit': (
    <>
      <circle cx="8" cy="8" r="3.4" />
      <path d="M1.5 8h3.1M11.4 8h3.1" />
    </>
  ),
  'git-pull-request': (
    <>
      <circle cx="4.2" cy="3.6" r="1.7" />
      <circle cx="4.2" cy="12.4" r="1.7" />
      <circle cx="11.8" cy="12.4" r="1.7" />
      <path d="M4.2 5.3v5.4M11.8 10.7V6.4a2 2 0 0 0-2-2H7.4" />
      <path d="M9 2.6 7.2 4.4 9 6.2" />
    </>
  ),
  pipeline: (
    <>
      <circle cx="8" cy="8" r="5.9" />
      <path d="M6.8 5.7 10.3 8l-3.5 2.3z" />
    </>
  ),
  swap: <path d="M2.8 5.2h10.4M10.6 2.6l2.6 2.6-2.6 2.6M13.2 10.8H2.8M5.4 8.2l-2.6 2.6 2.6 2.6" />,
  'git-merge': (
    <>
      <circle cx="4" cy="4.2" r="1.7" />
      <circle cx="4" cy="11.8" r="1.7" />
      <circle cx="12" cy="8" r="1.7" />
      <path d="M4 5.9v4.2M4 8h4.6a3.4 3.4 0 0 0 3.4-3.4v1.6" />
    </>
  ),
  tag: (
    <>
      <path d="M2.5 3.2v4.4l5.9 5.9 4.6-4.6-5.9-5.9H2.5Z" />
      <circle cx="5.2" cy="5.9" r=".7" fill="currentColor" stroke="none" />
    </>
  ),
  stash: (
    <>
      <path d="M2.5 4.5h11v8h-11z" />
      <path d="M2.5 7.5h11M6 4.5V3.2h4v1.3" />
    </>
  ),
  refresh: (
    <>
      <path d="M12.7 6.2A5 5 0 1 0 13 9.4" />
      <path d="M12.7 2.8v3.6H9.1" />
    </>
  ),
  search: (
    <>
      <circle cx="7" cy="7" r="4.2" />
      <path d="m10.2 10.2 3 3" />
    </>
  ),
  plus: <path d="M8 3.2v9.6M3.2 8h9.6" />,
  minus: <path d="M3.2 8h9.6" />,
  close: <path d="m4 4 8 8M12 4l-8 8" />,
  check: <path d="m3.2 8.3 3 3 6.6-6.8" />,
  'check-all': <path d="m1.8 8.4 2.4 2.4 4.7-5M7.8 10.8l.9.9 5.5-6.5" />,
  trash: (
    <>
      <path d="M3 4.5h10M6.2 4.5V3h3.6v1.5M4.2 4.5l.6 8.2h6.4l.6-8.2" />
      <path d="M6.6 6.6v4M9.4 6.6v4" />
    </>
  ),
  play: <path d="M4.6 3.1 12.4 8l-7.8 4.9V3.1Z" fill="currentColor" stroke="none" />,
  stop: <rect x="4" y="4" width="8" height="8" rx="1" fill="currentColor" stroke="none" />,
  database: (
    <>
      <ellipse cx="8" cy="4" rx="4.8" ry="1.9" />
      <path d="M3.2 4v8c0 1 2.1 1.9 4.8 1.9s4.8-.9 4.8-1.9V4" />
      <path d="M3.2 8c0 1 2.1 1.9 4.8 1.9s4.8-.9 4.8-1.9" />
    </>
  ),
  table: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1" />
      <path d="M2.5 6.4h11M6.3 6.4V13" />
    </>
  ),
  key: (
    <>
      <circle cx="5.6" cy="6.2" r="2.6" />
      <path d="m7.5 8.2 5 5M10.2 9.8l1.5-1.5M11.8 11.4l1.4-1.4" />
    </>
  ),
  file: (
    <>
      <path d="M4 2.5h5l3 3v8H4z" />
      <path d="M9 2.5v3h3" />
    </>
  ),
  'file-diff': (
    <>
      <path d="M4 2.5h5l3 3v8H4z" />
      <path d="M9 2.5v3h3M6 8h4M6 10.3h3" />
    </>
  ),
  folder: <path d="M2.2 4.2h4l1.2 1.4h6.4v7.2H2.2z" />,
  'folder-open': <path d="M2.2 4.2h4l1.2 1.4h6.4v2H4.1L2.2 13V4.2Z" />,
  terminal: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1" />
      <path d="m5 6.3 2 1.9-2 1.9M8.6 10.4h2.5" />
    </>
  ),
  history: (
    <>
      <path d="M3.1 8a4.9 4.9 0 1 0 1.4-3.4" />
      <path d="M3.1 3.3v2.6h2.6M8 5.4V8l1.9 1.2" />
    </>
  ),
  settings: (
    <>
      <circle cx="8" cy="8" r="2" />
      <path d="M8 1.9v1.7M8 12.4v1.7M1.9 8h1.7M12.4 8h1.7M3.7 3.7l1.2 1.2M11.1 11.1l1.2 1.2M12.3 3.7l-1.2 1.2M4.9 11.1l-1.2 1.2" />
    </>
  ),
  'cloud-download': (
    <>
      <path d="M4.3 11.6A2.8 2.8 0 0 1 4 6.1a3.6 3.6 0 0 1 6.9-1.3 2.8 2.8 0 0 1 .8 5.4" />
      <path d="M8 7.8v5M6 10.8l2 2 2-2" />
    </>
  ),
  'cloud-upload': (
    <>
      <path d="M4.3 11.6A2.8 2.8 0 0 1 4 6.1a3.6 3.6 0 0 1 6.9-1.3 2.8 2.8 0 0 1 .8 5.4" />
      <path d="M8 12.8v-5M6 9.8l2-2 2 2" />
    </>
  ),
  'arrow-up': <path d="M8 13V3M4.3 6.7 8 3l3.7 3.7" />,
  'arrow-down': <path d="M8 3v10M4.3 9.3 8 13l3.7-3.7" />,
  more: (
    <g fill="currentColor" stroke="none">
      <circle cx="3.4" cy="8" r="1.1" />
      <circle cx="8" cy="8" r="1.1" />
      <circle cx="12.6" cy="8" r="1.1" />
    </g>
  ),
  discard: (
    <>
      <path d="M3.1 8a4.9 4.9 0 1 1 1.4 3.4" />
      <path d="M3.1 13v-2.6h2.6" />
    </>
  ),
  edit: (
    <>
      <path d="M9.8 3.2 12.8 6.2 6 13H3v-3z" />
      <path d="m8.6 4.4 3 3" />
    </>
  ),
  copy: (
    <>
      <rect x="5.2" y="5.2" width="7.6" height="8" rx="1" />
      <path d="M10.6 5.2V3.4H3.2v8h1.8" />
    </>
  ),
  external: (
    <>
      <path d="M9 3h4v4M13 3 7.4 8.6" />
      <path d="M11.5 9v3.5h-9v-9H6" />
    </>
  ),
  filter: <path d="M2.5 3.5h11L9.4 8.4v4.1l-2.8 1V8.4z" />,
  sort: <path d="M5 3v10M2.5 10.5 5 13l2.5-2.5M11 13V3M8.5 5.5 11 3l2.5 2.5" />,
  save: (
    <>
      <path d="M3 2.5h7.3L13.5 5.7V13a.5.5 0 0 1-.5.5H3a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5Z" />
      <path d="M5.2 2.5v3.4h5V2.5M5 13.5V9h6v4.5" />
    </>
  ),
  wrap: (
    <>
      <path d="M2.5 4h11M2.5 8h7.5a2.3 2.3 0 0 1 0 4.6H7.4" />
      <path d="M9 10.7 7.4 12.6l1.6 1.9" />
      <path d="M2.5 12h2.5" />
    </>
  ),
  dot: <circle cx="8" cy="8" r="3" fill="currentColor" stroke="none" />,
  link: (
    <>
      <path d="M6.5 9.5 9.5 6.5" />
      <path d="M7.2 5.1 8.4 3.9a2.6 2.6 0 0 1 3.7 3.7l-1.2 1.2M8.8 10.9l-1.2 1.2a2.6 2.6 0 0 1-3.7-3.7l1.2-1.2" />
    </>
  ),
  eye: (
    <>
      <path d="M1.8 8S4 4.2 8 4.2 14.2 8 14.2 8 12 11.8 8 11.8 1.8 8 1.8 8Z" />
      <circle cx="8" cy="8" r="1.9" />
    </>
  ),
  code: <path d="m5.5 4.5-4 3.5 4 3.5M10.5 4.5l4 3.5-4 3.5M9 2.8 7 13.2" />,
  warning: (
    <>
      <path d="M8 2.3 14 13H2z" />
      <path d="M8 6v3.2" />
      <circle cx="8" cy="11.3" r=".6" fill="currentColor" stroke="none" />
    </>
  ),
  info: (
    <>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M8 7.2v3.6" />
      <circle cx="8" cy="5.3" r=".6" fill="currentColor" stroke="none" />
    </>
  ),
  error: (
    <>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M8 5v3.6" />
      <circle cx="8" cy="10.7" r=".6" fill="currentColor" stroke="none" />
    </>
  ),
  success: (
    <>
      <circle cx="8" cy="8" r="5.6" />
      <path d="m5.2 8.1 2 2 3.8-4" />
    </>
  ),
  'branch-plus': (
    <>
      <circle cx="4.2" cy="3.6" r="1.7" />
      <circle cx="4.2" cy="12.4" r="1.7" />
      <path d="M4.2 5.3v5.4M4.2 8.4h3.4M12 3.2v4M10 5.2h4" />
    </>
  ),
  user: (
    <>
      <circle cx="8" cy="5.2" r="2.4" />
      <path d="M3.6 13c.5-2.5 2.3-3.7 4.4-3.7s3.9 1.2 4.4 3.7" />
    </>
  ),
  calendar: (
    <>
      <rect x="2.8" y="3.4" width="10.4" height="9.6" rx="1" />
      <path d="M2.8 6.4h10.4M5.6 2.3v2.2M10.4 2.3v2.2" />
    </>
  ),
  lock: (
    <>
      <rect x="3.6" y="7" width="8.8" height="6.2" rx="1" />
      <path d="M5.6 7V5.2a2.4 2.4 0 0 1 4.8 0V7" />
    </>
  ),
  layers: (
    <>
      <path d="m8 2.5 5.5 3L8 8.5l-5.5-3z" />
      <path d="m2.5 8 5.5 3 5.5-3M2.5 10.7l5.5 3 5.5-3" />
    </>
  ),
  star: <path d="m8 2.4 1.7 3.8 4 .45-3 2.8.86 4-3.56-2.05L4.44 13.4l.86-4-3-2.8 4-.45z" />,
  globe: (
    <>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M2.4 8h11.2M8 2.4c2.7 2.9 2.7 8.3 0 11.2M8 2.4c-2.7 2.9-2.7 8.3 0 11.2" />
    </>
  ),
  zap: <path d="M9.3 1.9 3.9 8.9h3.3l-.5 5.2 5.4-7h-3.3z" />,
  clock: (
    <>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M8 4.8V8l2.2 1.4" />
    </>
  ),
  'folder-plus': (
    <>
      <path d="M2.2 4.2h4l1.2 1.4h6.4v7.2H2.2z" />
      <path d="M8 8.3v3.2M6.4 9.9h3.2" />
    </>
  ),
  palette: (
    <>
      <path d="M8 2.2a5.8 5.8 0 0 0 0 11.6c1.15 0 1.6-.8 1.15-1.65-.5-1 .2-1.95 1.35-1.95h1.2c1.15 0 2.1-.95 2.1-2.1A5.8 5.8 0 0 0 8 2.2Z" />
      <circle cx="5.7" cy="6" r=".75" fill="currentColor" stroke="none" />
      <circle cx="8" cy="5" r=".75" fill="currentColor" stroke="none" />
      <circle cx="10.3" cy="6.2" r=".75" fill="currentColor" stroke="none" />
    </>
  ),
} as const satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;

export function Icon({
  name,
  size = 16,
  className,
  ...rest
}: { name: IconName; size?: number } & Omit<SVGProps<SVGSVGElement>, 'name'>) {
  return (
    <svg
      className={`lat-icon ${className ?? ''}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.35}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {PATHS[name]}
    </svg>
  );
}

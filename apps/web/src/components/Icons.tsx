import type { SVGProps } from 'react';

/** Angular, monoline icon set drawn for NUEVA (1.6px strokes, mitred joins). */
type P = SVGProps<SVGSVGElement>;
const base = (p: P) => ({
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.6,
  strokeLinejoin: 'miter' as const,
  strokeLinecap: 'square' as const,
  'aria-hidden': true,
  focusable: false,
  ...p,
});

export const IconSend = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 19V5M6 11l6-6 6 6" />
  </svg>
);
export const IconStop = (p: P) => (
  <svg {...base(p)}>
    <path d="M7 7h10v10H7z" fill="currentColor" stroke="none" />
  </svg>
);
export const IconAttach = (p: P) => (
  <svg {...base(p)}>
    <path d="M16 8l-7.5 7.5a2 2 0 01-2.8-2.8L14 4.4a3.5 3.5 0 015 5l-8 8a5 5 0 01-7.1-7.1L11 3.2" />
  </svg>
);
export const IconMic = (p: P) => (
  <svg {...base(p)}>
    <path d="M9 4h6v9H9zM5 11v1a7 7 0 0014 0v-1M12 19v3" />
  </svg>
);
export const IconSpeaker = (p: P) => (
  <svg {...base(p)}>
    <path d="M4 9h4l5-4v14l-5-4H4zM16.5 8.5a5 5 0 010 7M19 6a8.5 8.5 0 010 12" />
  </svg>
);
export const IconHistory = (p: P) => (
  <svg {...base(p)}>
    <path d="M4 6h16M4 12h16M4 18h10" />
  </svg>
);
export const IconSearch = (p: P) => (
  <svg {...base(p)}>
    <path d="M10.5 4l4.5 0 3 3v4.5l-3 3h-4.5l-3-3V7zM16.5 16.5L21 21" />
  </svg>
);
export const IconClose = (p: P) => (
  <svg {...base(p)}>
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
);
export const IconChevron = (p: P) => (
  <svg {...base(p)}>
    <path d="M8 10l4 4 4-4" />
  </svg>
);
export const IconChevronRight = (p: P) => (
  <svg {...base(p)}>
    <path d="M10 8l4 4-4 4" />
  </svg>
);
export const IconCheck = (p: P) => (
  <svg {...base(p)}>
    <path d="M5 12.5l4.5 4.5L19 7" />
  </svg>
);
export const IconPlus = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);
export const IconCopy = (p: P) => (
  <svg {...base(p)}>
    <path d="M9 9h11v11H9zM5 15H4V4h11v1" />
  </svg>
);
export const IconTrash = (p: P) => (
  <svg {...base(p)}>
    <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />
  </svg>
);
export const IconExpand = (p: P) => (
  <svg {...base(p)}>
    <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
  </svg>
);
export const IconGear = (p: P) => (
  <svg {...base(p)}>
    <path d="M9 3h6l1 3 3 1.5 2 2.5-1.5 3 1.5 3-2 2.5-3 1.5-1 3H9l-1-3-3-1.5-2-2.5 1.5-3L3 10l2-2.5L8 6z" />
    <path d="M12 9.5l2.2 1.2v2.6L12 14.5l-2.2-1.2v-2.6z" />
  </svg>
);
export const IconGuest = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z" />
  </svg>
);
export const IconExit = (p: P) => (
  <svg {...base(p)}>
    <path d="M14 4H5v16h9M10 12h10M17 9l3 3-3 3" />
  </svg>
);
export const IconRefresh = (p: P) => (
  <svg {...base(p)}>
    <path d="M20 12a8 8 0 11-2.3-5.6M20 4v5h-5" />
  </svg>
);
export const IconDownload = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 4v11M7 10l5 5 5-5M4 20h16" />
  </svg>
);
export const IconUpload = (p: P) => (
  <svg {...base(p)}>
    <path d="M12 20V9M7 14l5-5 5 5M4 4h16" />
  </svg>
);
export const IconFile = (p: P) => (
  <svg {...base(p)}>
    <path d="M6 3h8l4 4v14H6zM14 3v4h4" />
  </svg>
);
export const IconPause = (p: P) => (
  <svg {...base(p)}>
    <path d="M8 5v14M16 5v14" />
  </svg>
);
export const IconPlay = (p: P) => (
  <svg {...base(p)}>
    <path d="M7 5l12 7-12 7z" />
  </svg>
);
export const IconKeyboard = (p: P) => (
  <svg {...base(p)}>
    <path d="M3 6h18v12H3zM7 10h1M11 10h1M15 10h2M7 14h10" />
  </svg>
);

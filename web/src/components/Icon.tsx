/** Stroke icons drawn in currentColor, the same set beginning_me uses. Decorative: always aria-hidden. */
const PATHS = {
  inbox: <path d="M3 13h5l1.5 3h5L16 13h5M3 13l3-8h12l3 8v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" />,
  notes: (
    <>
      <path d="M6 3h9l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />
      <path d="M14 3v5h5M8.5 12.5h7M8.5 16.5h5" />
    </>
  ),
  trash: <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" />,
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2v3M12 19v3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1 7 17M17 7l2.1-2.1" />
    </>
  ),
  savings: (
    <>
      <path d="M5 11a7 6 0 0 1 12.5-3.6L20 6.5v4l1 .5v3l-1.5.5A7 6 0 0 1 16 18v2.5h-2.5V19h-4v1.5H7V18a7 6 0 0 1-2-7z" />
      <path d="M10 7.5h3.5" />
    </>
  ),
  sakura: (
    <>
      <circle cx="12" cy="12" r="2" />
      <path d="M12 10C10 7.5 10 4.5 12 2.5c2 2 2 5 0 7.5M14 12c2.5-2 5.5-2 7.5 0-2 2-5 2-7.5 0M10 12C7.5 10 4.5 10 2.5 12c2 2 5 2 7.5 0M12 14c-2 2.5-2 5.5 0 7.5 2-2 2-5 0-7.5" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  search: <path d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20.5 20.5 16 16" />,
  check: <path d="m4.5 12.5 5 5 10-11" />,
  cloud: <path d="M7 18.5a4.5 4.5 0 0 1-.6-9A6 6 0 0 1 18 10.6a4 4 0 0 1-.8 7.9z" />,
  send: <path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" />,
  back: <path d="M19 12H5M11.5 5.5 5 12l6.5 6.5" />,
  warn: <path d="M12 4 2.8 19.5h18.4zM12 10v4.5M12 17.2h.01" />,
  close: <path d="M18 6 6 18M6 6l12 12" />,
  more: <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth={3} />,
  grip: <path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" strokeWidth={3} />,
  todo: <path d="M4 6.5 5.5 8 8.5 5M4 16.5 5.5 18l3-3M12.5 6.5H20M12.5 16.5H20" />,
  restore: <path d="M4 5v5h5M4.5 10a8 8 0 1 1-.5 4" />,
  download: <path d="M12 3v12M7 10.5l5 5 5-5M4 20.5h16" />,
  upload: <path d="M12 16V4M7 8.5l5-5 5 5M4 20.5h16" />,
  eye: (
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="2.8" />
    </>
  ),
  eyeOff: <path d="M4 4l16 16M9.9 5.8A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.500a17 17 0 0 1-3 3.700M6.3 7.800A16.5 16.5 0 0 0 2.5 12S6 18.5 12 18.500c1.5 0 2.9-.4 4.1-1" />,
  logout: <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />,
};

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}

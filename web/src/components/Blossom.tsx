import type { ReactElement } from 'react';
import type { ToastKind } from '../lib/toast.ts';

// A five-petal sakura blossom. Petals take the colour of `currentColor`'s pastel
// (--blossom-petal), the centre carries a small sign for the kind of status.

const PETAL = 'M0 -2.2C-4.6 -4.6 -6.6 -9.6 -4.1 -14.2C-2.6 -15.6 -1 -14.6 0 -12.6C1 -14.6 2.6 -15.6 4.1 -14.2C6.6 -9.6 4.6 -4.6 0 -2.2Z';

const GLYPHS: Record<ToastKind, ReactElement> = {
  success: <path d="M-3 0.2 -0.9 2.3 3.1 -2" />,
  error: <path d="M-2.4 -2.4 2.4 2.4M2.4 -2.4 -2.4 2.4" />,
  warning: (
    <>
      <path d="M0 -3V0.9" />
      <circle cx="0" cy="3" r="0.35" />
    </>
  ),
  info: (
    <>
      <circle cx="0" cy="-3" r="0.35" />
      <path d="M0 -0.6V3.2" />
    </>
  ),
};

export function Blossom({ size = 32, kind, className }: { size?: number; kind?: ToastKind; className?: string }) {
  return (
    <svg className={`blossom${className ? ` ${className}` : ''}`} width={size} height={size} viewBox="-17 -17 34 34" aria-hidden="true" focusable="false">
      <g className="blossom-petals">
        {[0, 72, 144, 216, 288].map((r) => (
          <path key={r} d={PETAL} transform={`rotate(${r})`} />
        ))}
      </g>
      <circle className="blossom-heart" r={kind ? 6.4 : 3.6} />
      {kind ? (
        <g className="blossom-glyph" fill="none" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          {GLYPHS[kind]}
        </g>
      ) : (
        [0, 72, 144, 216, 288].map((r) => <circle key={r} className="blossom-stamen" r="0.9" cy="-5.2" transform={`rotate(${r + 36})`} />)
      )}
    </svg>
  );
}

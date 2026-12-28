import { useMemo } from 'react';
import { circ, flower } from '../lib/sakura.ts';

const W = 1440;
const H = 900;

type Curve = [number, number, number, number, number, number];

// Sakura boughs as [start, control, end], drawn from the left edge of a
// 460x280 box. Each bough is its own SVG pinned to a top corner and sized in
// CSS, so phones keep both of them instead of cropping them off the sides.
const BOUGH_W = 460;
const BOUGH_H = 280;
const BOUGHS: Record<'left' | 'right', { seed: number; curves: Curve[] }> = {
  left: {
    seed: 5,
    curves: [
      [-30, 112, 170, 138, 340, 84],
      [150, 124, 220, 184, 312, 202],
      [262, 104, 322, 60, 408, 48],
      [60, 120, 96, 176, 132, 216],
    ],
  },
  right: {
    seed: 61,
    curves: [
      [-30, 66, 150, 112, 314, 88],
      [140, 90, 204, 158, 294, 176],
      [244, 96, 292, 50, 372, 44],
      [-30, 176, 50, 190, 122, 240],
    ],
  },
};

function seeded(seed: number) {
  return () => {
    const x = Math.sin(seed++ * 12.9898 + 4.1) * 43758.5453;
    return x - Math.floor(x);
  };
}

function Bough({ side }: { side: 'left' | 'right' }) {
  const { curves, seed } = BOUGHS[side];
  const art = useMemo(() => {
    const R = seeded(seed);
    const blossoms: [string, string, string] = ['', '', ''];
    let centers = '';
    for (const [x0, y0, cx, cy, x1, y1] of curves) {
      for (let i = 0; i < 26; i++) {
        const t = 0.12 + 0.88 * Math.sqrt(R()); // denser toward the tips
        const bx = (1 - t) ** 2 * x0 + 2 * (1 - t) * t * cx + t * t * x1;
        const by = (1 - t) ** 2 * y0 + 2 * (1 - t) * t * cy + t * t * y1;
        const a = R() * 6.283;
        const r = R() * 28;
        const x = bx + Math.cos(a) * r;
        const y = by + Math.sin(a) * r * 0.8;
        const pr = 4.5 + R() * 5;
        blossoms[i % 3] += flower(x, y, pr, R() * 1.26);
        centers += circ(x, y, pr * 0.3);
      }
    }
    return { blossoms, centers };
  }, [curves, seed]);

  return (
    <svg className={`auth-bough auth-bough-${side}`} viewBox={`0 0 ${BOUGH_W} ${BOUGH_H}`}>
      <g fill="none" strokeLinecap="round" style={{ stroke: 'var(--bd-bark)' }}>
        {curves.map(([x0, y0, cx, cy, x1, y1], i) => (
          <path key={i} d={`M${x0} ${y0}Q${cx} ${cy} ${x1} ${y1}`} strokeWidth={i === 0 ? 9 : 5} />
        ))}
      </g>
      <path d={art.blossoms[0]} style={{ fill: 'var(--bd-petal-1)' }} />
      <path d={art.blossoms[1]} style={{ fill: 'var(--bd-petal-2)' }} />
      <path d={art.blossoms[2]} style={{ fill: 'var(--bd-petal-3)' }} />
      <path d={art.centers} style={{ fill: 'var(--bd-center)' }} />
    </svg>
  );
}

const ridge = (x: number, base: number, amp: number, len: number, phase: number) => base + amp * Math.sin(x / len + phase);

function hill(base: number, amp: number, len: number, phase: number) {
  let d = `M-20 ${H}`;
  for (let x = -20; x <= W + 20; x += 40) d += `L${x} ${ridge(x, base, amp, len, phase).toFixed(1)}`;
  return d + `L${W + 20} ${H}Z`;
}

/**
 * Drawn sakura landscape behind the sign-in pages. Colours come from CSS
 * variables, so it turns into a night scene with the dark theme. Sky, land and
 * boughs are separate layers: the land fills the screen, while the sun or moon
 * and the boughs are placed by CSS to suit phones and wide windows alike.
 */
export function AuthBackdrop() {
  const scene = useMemo(() => {
    const R = seeded(841);

    // round sakura groves sitting on the middle hills
    const groves: [string, string, string] = ['', '', ''];
    for (let x = -40; x <= W + 40; x += 34 + R() * 26) {
      const y = ridge(x, 640, 26, 170, 0.6) + 6;
      for (let k = 0; k < 3; k++) {
        const r = 18 + R() * 20;
        groves[(k + Math.round(x)) % 3] += circ(x + (k - 1) * r * 0.8, y - r * 0.55 - k * 4, r);
      }
    }

    const stars = Array.from({ length: 34 }, () => [R() * W, R() * 360, 0.8 + R() * 1.3, R() * 4] as const);
    return { groves, stars };
  }, []);

  return (
    <div className="auth-backdrop" aria-hidden="true">
      <svg className="auth-land" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMax slice">
        <defs>
          <linearGradient id="bd-mist" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" style={{ stopColor: 'var(--bd-mist)', stopOpacity: 0 }} />
            <stop offset="1" style={{ stopColor: 'var(--bd-mist)', stopOpacity: 0.85 }} />
          </linearGradient>
        </defs>

        <g className="sky-night">
          {scene.stars.map(([x, y, r, d], i) => (
            <circle key={i} className="star" cx={x.toFixed(0)} cy={y.toFixed(0)} r={r.toFixed(1)} fill="#FFF6E0" style={{ animationDelay: `${d.toFixed(1)}s` }} />
          ))}
        </g>

        {/* distant mountain with a snowy cap */}
        <path d="M380 600 L640 330 Q720 262 800 330 L1080 600 Z" style={{ fill: 'var(--bd-far)' }} />
        <path d="M640 330 Q720 262 800 330 L772 352 L744 336 L720 360 L694 338 L668 356 Z" style={{ fill: 'var(--bd-snow)' }} />
        <path d={hill(560, 22, 210, 1.4)} style={{ fill: 'var(--bd-far)' }} opacity="0.75" />
        <rect x="0" y="470" width={W} height="200" fill="url(#bd-mist)" />

        {/* middle hills with groves */}
        <path d={scene.groves[0]} style={{ fill: 'var(--bd-grove-1)' }} />
        <path d={scene.groves[1]} style={{ fill: 'var(--bd-grove-2)' }} />
        <path d={scene.groves[2]} style={{ fill: 'var(--bd-grove-3)' }} />
        <path d={hill(640, 26, 170, 0.6)} style={{ fill: 'var(--bd-mid)' }} />
        <path d={hill(760, 24, 140, 2.2)} style={{ fill: 'var(--bd-near)' }} />
      </svg>

      {/* day: soft sun · night: moon */}
      <svg className="auth-orb" viewBox="0 0 300 300">
        <defs>
          <radialGradient id="bd-sun" cx="0.5" cy="0.5" r="0.5">
            <stop offset="0" stopColor="#FFFFFF" stopOpacity="0.95" />
            <stop offset="0.4" stopColor="#FFE7EF" stopOpacity="0.55" />
            <stop offset="1" stopColor="#FFE7EF" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="bd-moonglow" cx="0.5" cy="0.5" r="0.5">
            <stop offset="0" stopColor="#FFF1C9" stopOpacity="0.4" />
            <stop offset="1" stopColor="#FFE3B0" stopOpacity="0" />
          </radialGradient>
        </defs>
        <circle className="sky-sun" cx="150" cy="150" r="150" fill="url(#bd-sun)" />
        <g className="sky-night">
          <circle cx="150" cy="150" r="150" fill="url(#bd-moonglow)" />
          <circle cx="150" cy="150" r="38" fill="#FCF1D2" />
          <circle cx="138" cy="138" r="7" fill="#E9D6A6" opacity="0.5" />
          <circle cx="164" cy="162" r="5" fill="#E9D6A6" opacity="0.5" />
        </g>
      </svg>

      <Bough side="left" />
      <Bough side="right" />
    </div>
  );
}

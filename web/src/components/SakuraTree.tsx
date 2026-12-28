import { useMemo } from 'react';
import { buildGround, SCENE_H, SCENE_W } from '../lib/sakura.ts';
import { SakuraCanvas } from './SakuraCanvas.tsx';

const PETAL = 'M0 0C-4.5 -2.5 -6.5 -8 -4 -13C-2.5 -14.5 -1 -13.5 0 -11.5C1 -13.5 2.5 -14.5 4 -13C6.5 -8 4.5 -2.5 0 0Z';
// Fixed star field for the night sky: [x, y, r, twinkle delay s].
const STARS: [number, number, number, number][] = [
  [28, 34, 1.1, 0], [64, 82, 0.8, 1.4], [96, 22, 1.3, 2.6], [138, 58, 0.7, 0.8], [172, 18, 1, 3.1],
  [210, 44, 0.8, 1.9], [318, 26, 1.2, 0.5], [334, 118, 0.8, 2.2], [22, 132, 0.9, 3.6], [196, 96, 0.6, 1.1],
  [118, 120, 0.7, 2.9], [300, 160, 0.7, 1.6], [46, 196, 0.6, 0.3], [240, 12, 0.7, 2.4],
];

/** The sakura tree in its garden, day or night with the theme. Purely decorative. */
export function SakuraTree() {
  const s = useMemo(() => buildGround(), []);
  return (
    <div className="scene" aria-hidden="true">
      <svg viewBox={`0 0 ${SCENE_W} ${SCENE_H}`} aria-hidden="true">
        <defs>
          <radialGradient id="sk-grass" cx="0.5" cy="0.2" r="0.8">
            <stop offset="0" style={{ stopColor: 'var(--grass-1)' }} />
            <stop offset="1" style={{ stopColor: 'var(--grass-2)' }} />
          </radialGradient>
          <radialGradient id="sk-glow" cx="0.5" cy="0.5" r="0.5">
            <stop offset="0" stopColor="#FFFFFF" stopOpacity="0.9" />
            <stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="sk-moonglow" cx="0.5" cy="0.5" r="0.5">
            <stop offset="0" stopColor="#FFF1C9" stopOpacity="0.45" />
            <stop offset="0.35" stopColor="#FFE3B0" stopOpacity="0.16" />
            <stop offset="1" stopColor="#FFE3B0" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="sk-moon" cx="0.4" cy="0.38" r="0.65">
            <stop offset="0" stopColor="#FFFBEA" />
            <stop offset="0.7" stopColor="#FCEFC8" />
            <stop offset="1" stopColor="#EFD9A6" />
          </radialGradient>
        </defs>

        {/* Day: soft sun haze. Night: moon and stars. CSS picks one by theme. */}
        <circle className="sky-sun" cx="268" cy="78" r="70" fill="url(#sk-glow)" />
        <g className="sky-night">
          {STARS.map(([x, y, r, d], i) => (
            <circle key={i} className="star" cx={x} cy={y} r={r} fill="#FFF6E0" style={{ animationDelay: `${d}s` }} />
          ))}
          <circle cx="272" cy="70" r="62" fill="url(#sk-moonglow)" />
          <circle cx="272" cy="70" r="17" fill="url(#sk-moon)" />
          <g fill="#E6CF98" opacity="0.55">
            <circle cx="266" cy="64" r="3.2" />
            <circle cx="278" cy="74" r="2.3" />
            <circle cx="268" cy="78" r="1.6" />
            <circle cx="279" cy="62" r="1.3" />
          </g>
        </g>
        <path d="M-600 352 L-10 352 C60 318 120 330 180 340 C240 350 300 318 360 334 L950 334 L950 420 L-600 420 Z" style={{ fill: 'var(--hill)' }} />
        <ellipse cx="175" cy="410" rx="230" ry="44" fill="url(#sk-grass)" />
        <ellipse cx="178" cy="398" rx="70" ry="10" style={{ fill: 'var(--grass-3)' }} opacity="0.5" />
      </svg>

      <SakuraCanvas />

      <svg className="scene-front" viewBox={`0 0 ${SCENE_W} ${SCENE_H}`} aria-hidden="true">
        <path d={s.carpet[0]} fill="#F3A3C1" />
        <path d={s.carpet[1]} fill="#FAC8DA" />
        {s.falling.map((p, i) => (
          <g key={i} transform={`translate(${p.x} ${p.y}) scale(${p.s.toFixed(2)})`}>
            <path className="petal-fall" d={PETAL} fill={p.color} stroke="#EFA3C2" strokeWidth="0.5" style={{ animationDuration: `${p.dur}s`, animationDelay: `${p.delay}s` }} />
          </g>
        ))}
      </svg>
    </div>
  );
}

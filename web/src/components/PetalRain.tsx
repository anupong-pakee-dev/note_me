import { useMemo } from 'react';

const PETAL = 'M0 0C-4.5 -2.5 -6.5 -8 -4 -13C-2.5 -14.5 -1 -13.5 0 -11.5C1 -13.5 2.5 -14.5 4 -13C6.5 -8 4.5 -2.5 0 0Z';
const PINKS = ['#FFE6F0', '#FDD3E4', '#FBC0D6', '#F7A9C8', '#FFF4F8'];

/**
 * Sakura petals drifting down over the whole screen. It sits above the page
 * (petals pass in front of the form) but ignores the pointer, so every field
 * and button underneath stays usable. Purely decorative.
 */
export function PetalRain({ count = 36, seed = 11 }: { count?: number; seed?: number }) {
  const petals = useMemo(() => {
    let s = seed;
    const R = () => {
      const x = Math.sin(s++ * 12.9898 + 4.1) * 43758.5453;
      return x - Math.floor(x);
    };
    return Array.from({ length: count }, (_, i) => {
      const near = R() < 0.16; // a few big, soft petals close to the "camera"
      return {
        path: ['a', 'b', 'c'][i % 3],
        near,
        left: R() * 100 - 4,
        size: Math.round(near ? 24 + R() * 10 : 11 + R() * 10),
        color: PINKS[i % PINKS.length],
        dur: near ? 8 + R() * 3 : 11 + R() * 8,
        delay: -R() * 18,
      };
    });
  }, [count, seed]);

  return (
    <div className="petal-rain" aria-hidden="true">
      {petals.map((p, i) => (
        <svg
          key={i}
          className={`rain-petal rain-${p.path}${p.near ? ' rain-near' : ''}`}
          viewBox="-8 -15 16 16"
          width={p.size}
          height={p.size}
          style={{ left: `${p.left.toFixed(1)}%`, color: p.color, animationDuration: `${p.dur.toFixed(1)}s`, animationDelay: `${p.delay.toFixed(1)}s` }}
        >
          <path d={PETAL} fill="currentColor" stroke="#E98AB0" strokeWidth="0.4" />
        </svg>
      ))}
    </div>
  );
}

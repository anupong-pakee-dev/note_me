// Decorative sakura tree and falling petals behind every screen.
// Pure decoration: hidden from assistive tech, never takes clicks, and stops
// moving when the person asks for reduced motion (see styles.css).

interface Petal {
  left: string;
  size: string;
  delay: string;
  fall: string;
  flip: string;
  opacity: number;
  variant: number;
}

// Fixed pseudo-random layout so petals don't jump between renders.
const PETALS: Petal[] = Array.from({ length: 16 }, (_, i) => {
  const r = (k: number) => {
    const x = Math.sin((i + 1) * 9301 + k * 4973) * 10000;
    return x - Math.floor(x);
  };
  return {
    left: `${(r(1) * 100).toFixed(1)}%`,
    size: `${(11 + r(2) * 10).toFixed(0)}px`,
    delay: `${(-r(3) * 14).toFixed(1)}s`,
    fall: `${(11 + r(4) * 10).toFixed(1)}s`,
    flip: `${(2.4 + r(5) * 2.4).toFixed(1)}s`,
    opacity: Number((0.65 + r(6) * 0.35).toFixed(2)),
    variant: i % 3,
  };
});

export function SakuraScene() {
  return (
    <div className="sakura" aria-hidden="true">
      <div className="sakura-tree">
        <img src="/sakura/trunk.svg" alt="" draggable={false} />
        <img className="sakura-crown" src="/sakura/crown.svg" alt="" draggable={false} />
      </div>
      <img className="sakura-branch" src="/sakura/branch.svg" alt="" draggable={false} />
      <div className="sakura-petals">
        {PETALS.map((p, i) => (
          <span
            key={i}
            className="petal"
            style={{ left: p.left, width: p.size, height: p.size, opacity: p.opacity, animationDuration: p.fall, animationDelay: p.delay }}
          >
            <img src={`/sakura/petal-${p.variant}.svg`} alt="" draggable={false} style={{ animationDuration: p.flip }} />
          </span>
        ))}
      </div>
    </div>
  );
}

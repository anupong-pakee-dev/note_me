import { useEffect, useRef } from 'react';
import { branchGrowth, buildTree, layoutTree, ROOT_Y, SCENE_W } from '../lib/sakura.ts';

const TAU = Math.PI * 2;
const BARK = ['#3b2129', '#422530', '#4a2a35', '#53303b', '#5d3642', '#683d4a', '#734552', '#7e4d5b'];
// [petal tip, petal base], deepest pink first.
const TINTS: [string, string][] = [['#f7a8c6', '#e0628f'], ['#ffc9dc', '#f27aa5'], ['#ffe6f0', '#ff86b0'], ['#fff6fa', '#ff9dc0']];
const GROW_SECONDS = 2.6;
const FRAME_MS = 1000 / 40;

/** One five-petal blossom with notched tips and yellow stamens, drawn once and stamped many times. */
function makeFlower([tip, base]: [string, string]) {
  const S = 96;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  if (!g) return c;
  const R = S * 0.47;
  g.translate(S / 2, S / 2);
  const fill = g.createLinearGradient(0, 0, 0, -R);
  fill.addColorStop(0, base);
  fill.addColorStop(0.55, tip);
  fill.addColorStop(1, tip);
  for (let i = 0; i < 5; i++) {
    g.save();
    g.rotate((i * TAU) / 5);
    g.beginPath();
    g.moveTo(0, 0);
    g.bezierCurveTo(-0.55 * R, -0.3 * R, -0.5 * R, -0.85 * R, -0.14 * R, -R);
    g.lineTo(0, -0.86 * R);
    g.lineTo(0.14 * R, -R);
    g.bezierCurveTo(0.5 * R, -0.85 * R, 0.55 * R, -0.3 * R, 0, 0);
    g.closePath();
    g.fillStyle = fill;
    g.fill();
    g.strokeStyle = 'rgba(205,75,125,.5)';
    g.lineWidth = 1.6;
    g.stroke();
    g.restore();
  }
  g.fillStyle = 'rgba(235,60,115,.6)';
  g.beginPath();
  g.arc(0, 0, R * 0.2, 0, TAU);
  g.fill();
  g.strokeStyle = 'rgba(255,230,160,.9)';
  g.fillStyle = '#ffd95e';
  for (let i = 0; i < 10; i++) {
    const x = Math.cos((i * TAU) / 10 + 0.3) * R * 0.36;
    const y = Math.sin((i * TAU) / 10 + 0.3) * R * 0.36;
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(x, y);
    g.stroke();
    g.beginPath();
    g.arc(x, y, 2.2, 0, TAU);
    g.fill();
  }
  return c;
}

/**
 * The living part of the sakura scene: the tree grows once, comes into full bloom,
 * then sways. Still picture with reduced motion; paused while out of sight.
 */
export function SakuraCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const { branches, blossoms } = buildTree();
    const flowers = TINTS.map(makeFlower);
    const at = new Float32Array(branches.length * 6);
    const open = new Float32Array(blossoms.length); // 0 closed … 1 open
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let shown = 0;
    let time = 0;
    let last = 0;
    let raf = 0;
    let visible = true;

    const drawFlowers = (scale: number, back: boolean) => {
      blossoms.forEach((b, i) => {
        if (b.back !== back || open[i] < 0.02) return;
        const o = b.branch * 6;
        const u = 1 - b.t;
        const x = u * u * at[o] + 2 * u * b.t * at[o + 2] + b.t * b.t * at[o + 4] + b.dx;
        const y = u * u * at[o + 1] + 2 * u * b.t * at[o + 3] + b.t * b.t * at[o + 5] + b.dy;
        const e = open[i] - 1;
        const size = b.size * (1 + 2.7 * e ** 3 + 1.7 * e ** 2); // opens slightly past full size, then settles
        const rot = b.rot + Math.sin(time * 1.3 + b.rot) * 0.06;
        const c = Math.cos(rot) * scale;
        const s = Math.sin(rot) * scale;
        ctx.setTransform(c, s, -s, c, x * scale, y * scale);
        ctx.drawImage(flowers[b.tint], -size / 2, -size / 2, size, size);
      });
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
    };

    const draw = (grown: number, sway: number) => {
      const scale = canvas.width / SCENE_W;
      layoutTree(branches, at, time, sway, grown);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      drawFlowers(scale, true);

      ctx.lineCap = 'round';
      const root = branches[0].width * (0.35 + 0.65 * branchGrowth(branches[0], grown));
      ctx.fillStyle = BARK[0];
      ctx.beginPath();
      // Roots flare out from a point a little way up the trunk, which leans and sways.
      const neckX = at[0] + (at[2] - at[0]) * 0.4;
      const neckY = at[1] + (at[3] - at[1]) * 0.4;
      ctx.moveTo(at[0] - root * 1.2, ROOT_Y + 6);
      ctx.quadraticCurveTo(at[0] - root * 0.5, ROOT_Y + 2, neckX - root * 0.42, neckY);
      ctx.lineTo(neckX + root * 0.42, neckY);
      ctx.quadraticCurveTo(at[0] + root * 0.5, ROOT_Y + 2, at[0] + root * 1.2, ROOT_Y + 6);
      ctx.fill();
      for (const light of [false, true]) {
        ctx.globalAlpha = light ? 0.35 : 1;
        branches.forEach((b, i) => {
          const p = branchGrowth(b, grown);
          if (p <= 0 || (light && b.depth > 4)) return;
          const w = b.width * (0.35 + 0.65 * p);
          const o = i * 6;
          const dx = light ? b.width * 0.22 : 0;
          ctx.strokeStyle = light ? '#c995a6' : BARK[b.depth];
          ctx.lineWidth = light ? w * 0.28 : w;
          ctx.beginPath();
          ctx.moveTo(at[o] + dx, at[o + 1]);
          ctx.quadraticCurveTo(at[o + 2] + dx, at[o + 3], at[o + 4] + dx, at[o + 5]);
          ctx.stroke();
        });
      }
      ctx.globalAlpha = 1;
      drawFlowers(scale, false);
    };

    const still = () => {
      open.fill(1);
      draw(1, 0);
    };

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (now - last < FRAME_MS - 2) return;
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      time += dt;
      const grown = Math.min(1, time / GROW_SECONDS);
      // Flowers start opening while the last twigs are still growing.
      if (grown > 0.6) shown += (blossoms.length - shown) * Math.min(1, dt * 1.8);
      blossoms.forEach((b, i) => {
        const on = i < Math.round(shown) && branchGrowth(branches[b.branch], grown) >= b.t;
        open[i] = Math.max(0, Math.min(1, open[i] + (on ? dt : -dt) / 0.7));
      });
      draw(grown, 0.0035);
    };

    const restart = () => {
      cancelAnimationFrame(raf);
      if (motion.matches) still();
      else if (visible) raf = requestAnimationFrame(frame);
    };

    const resize = new ResizeObserver(() => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(canvas.clientWidth * dpr);
      canvas.height = Math.round(canvas.clientHeight * dpr);
      if (motion.matches) still();
      else draw(Math.min(1, time / GROW_SECONDS), 0.0035);
    });
    resize.observe(canvas);
    const seen = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      restart();
    });
    seen.observe(canvas);
    motion.addEventListener('change', restart);

    return () => {
      cancelAnimationFrame(raf);
      resize.disconnect();
      seen.disconnect();
      motion.removeEventListener('change', restart);
    };
  }, []);

  return <canvas ref={canvasRef} aria-hidden="true" />;
}

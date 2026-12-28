/**
 * The sakura tree, the same one beginning_me draws (always in full bloom here).
 * Everything is pure and seeded, so the tree looks the same every time.
 */

export interface FallingPetal { x: number; y: number; s: number; color: string; dur: number; delay: number }

export interface SakuraGround {
  carpet: [string, string];
  falling: FallingPetal[];
}

export interface Branch {
  /** Index of the parent branch, -1 for the trunk. Parents always come first. */
  parent: number;
  /** Angle relative to the parent (absolute for the trunk), radians. */
  turn: number;
  len: number;
  width: number;
  depth: number;
  curve: number;
  phase: number;
  /** When this branch starts and stops growing, 0..1 of the whole growth. */
  from: number;
  to: number;
}

export interface TreeBlossom {
  branch: number;
  /** Position along the branch (0..1), then an offset from it in scene units. */
  t: number;
  dx: number;
  dy: number;
  size: number;
  rot: number;
  /** Which flower drawing to use: 0 is the deepest pink. */
  tint: number;
  /** Drawn behind the branches. */
  back: boolean;
}

export interface SakuraTreeShape { branches: Branch[]; blossoms: TreeBlossom[] }

/** Where each branch is: x0 y0, control x y, x1 y1 (6 numbers per branch). */
export type TreeLayout = Float32Array;

export const SCENE_W = 350;
export const SCENE_H = 420;
const PINKS = ['#FFE6F0', '#FDD3E4', '#FBC0D6', '#F7A9C8'];

const f = (v: number) => v.toFixed(1);
export const circ = (x: number, y: number, r: number) =>
  `M${f(x - r)} ${f(y)}a${f(r)} ${f(r)} 0 1 0 ${f(2 * r)} 0a${f(r)} ${f(r)} 0 1 0 ${f(-2 * r)} 0`;
function ell(x: number, y: number, rx: number, ry: number, a: number) {
  const c = Math.cos(a) * rx;
  const s = Math.sin(a) * rx;
  const deg = f(a * 57.3);
  return `M${f(x - c)} ${f(y - s)}A${f(rx)} ${f(ry)} ${deg} 1 0 ${f(x + c)} ${f(y + s)}A${f(rx)} ${f(ry)} ${deg} 1 0 ${f(x - c)} ${f(y - s)}Z`;
}
/** Five-petal blossom as one SVG path. */
export function flower(x: number, y: number, pr: number, a0: number) {
  let o = '';
  for (let k = 0; k < 5; k++) {
    const a = a0 + k * 1.2566;
    o += ell(x + Math.cos(a) * pr, y + Math.sin(a) * pr, pr, pr * 0.68, a);
  }
  return o;
}

function seeded(seed: number) {
  return () => {
    const x = Math.sin(seed++ * 12.9898 + 4.1) * 43758.5453;
    return x - Math.floor(x);
  };
}

const TREE_SEED = 1039; // picked for a tall, even crown that fills the frame
const ROOT_X = 176;
export const ROOT_Y = 398;
export const MAX_DEPTH = 7;

/**
 * Place every branch. `sway` bends the tree (0 = still); `grown` is 0..1.
 * Children start at the current end of their parent, so growth and wind carry through.
 */
export function layoutTree(branches: Branch[], out: TreeLayout, time = 0, sway = 0, grown = 1): TreeLayout {
  const angles = new Float32Array(branches.length);
  branches.forEach((b, i) => {
    const o = i * 6;
    const root = b.parent < 0;
    const x0 = root ? ROOT_X : out[b.parent * 6 + 4];
    const y0 = root ? ROOT_Y : out[b.parent * 6 + 5];
    const a = (root ? 0 : angles[b.parent]) + b.turn + Math.sin(time * 0.9 + b.phase * 0.35 + b.depth * 0.4) * sway * b.depth;
    const len = b.len * branchGrowth(b, grown);
    angles[i] = a;
    const c = Math.cos(a);
    const s = Math.sin(a);
    out[o] = x0;
    out[o + 1] = y0;
    out[o + 2] = x0 + c * len * 0.5 - s * len * b.curve;
    out[o + 3] = y0 + s * len * 0.5 + c * len * b.curve;
    out[o + 4] = x0 + c * len;
    out[o + 5] = y0 + s * len;
  });
  return out;
}

export function branchGrowth(b: Branch, grown: number) {
  const t = Math.max(0, Math.min(1, (grown - b.from) / (b.to - b.from)));
  return 1 - (1 - t) ** 3;
}

/** The full tree; `blossoms` are in the order they open. */
export function buildTree(treeSeed = TREE_SEED): SakuraTreeShape {
  const R = seeded(treeSeed);
  const rand = (a: number, b: number) => a + R() * (b - a);
  const branches: Branch[] = [];

  const grow = (parent: number, parentAngle: number, angle: number, len: number, width: number, depth: number, from: number) => {
    const to = from + 0.35 + len / 125;
    const me = branches.length;
    branches.push({ parent, turn: angle - parentAngle, len, width, depth, curve: rand(-0.12, 0.12), phase: rand(0, 6.283), from, to });
    if (depth === MAX_DEPTH) return;
    const kids = depth === 0 ? 3 : R() < 0.3 ? 3 : 2;
    const spread = depth === 0 ? 0.6 : depth < 3 ? 0.4 : 0.38;
    for (let k = 0; k < kids; k++) {
      let a = angle + (k / (kids - 1) - 0.5) * 2 * spread + rand(-0.16, 0.16);
      a += (-Math.PI / 2 - a) * (depth < 3 ? 0.16 : 0.08);
      grow(me, angle, a, len * rand(0.72, 0.84), width * rand(0.62, 0.72), depth + 1, from + (to - from) * rand(0.7, 0.95));
    }
  };
  grow(-1, 0, -Math.PI / 2 + rand(-0.05, 0.05), 100, 17, 0, 0);

  const end = Math.max(...branches.map((b) => b.to));
  for (const b of branches) {
    b.from /= end;
    b.to /= end;
  }

  // Scale to the frame, leaving room for the flowers around the outer twigs.
  const at = layoutTree(branches, new Float32Array(branches.length * 6));
  let half = 0;
  let top = ROOT_Y;
  for (let i = 0; i < at.length; i += 6) {
    half = Math.max(half, Math.abs(at[i + 4] - ROOT_X));
    top = Math.min(top, at[i + 5]);
  }
  const k = Math.min(152 / half, (ROOT_Y - 34) / (ROOT_Y - top));
  for (const b of branches) b.len *= k;

  const blossoms: TreeBlossom[] = [];
  branches.forEach((b, i) => {
    const count = b.depth === MAX_DEPTH ? 5 : b.depth >= 4 ? 5 : b.depth === 3 ? 4 : 0;
    for (let n = 0; n < count; n++) {
      const a = rand(0, 6.283);
      const d = Math.sqrt(R()) * 8;
      const back = R() < 0.35;
      blossoms.push({
        branch: i,
        t: rand(0.25, 1),
        dx: Math.cos(a) * d,
        dy: Math.sin(a) * d,
        size: rand(9.5, 14.5),
        rot: rand(0, 6.283),
        tint: back ? Math.floor(R() * 2) : 1 + Math.floor(R() * 3),
        back,
      });
    }
  });
  // Shuffle once, so flowers open evenly across the crown and always in the same order.
  for (let i = blossoms.length - 1; i > 0; i--) {
    const j = Math.floor(R() * (i + 1));
    [blossoms[i], blossoms[j]] = [blossoms[j], blossoms[i]];
  }
  return { branches, blossoms };
}

/** Petals lying on the grass and drifting down from the crown. */
export function buildGround(): SakuraGround {
  const R = seeded(7);
  const carpet: [string, string] = ['', ''];
  for (let i = 0; i < 160; i++) {
    const a = R() * 6.283;
    const d = Math.sqrt(R());
    carpet[i % 2] += circ(176 + Math.cos(a) * d * 160, 398 + Math.sin(a) * d * 11, 1.1 + R() * 1.8);
  }
  const falling = Array.from({ length: 14 }, (_, i) => ({
    x: Math.round(30 + R() * 280),
    y: Math.round(60 + R() * 160),
    s: 0.6 + R() * 0.3,
    color: PINKS[i % 4],
    dur: Number((6 + R() * 5).toFixed(1)),
    delay: Number((-R() * 10).toFixed(1)),
  }));
  return { carpet, falling };
}

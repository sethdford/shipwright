// The ship's shape: hull, 16 sails and rigging, turned into vertex buffers.
// Model space: x runs stern to bow, y is up with the waterline at 0, z is beam.
// The ship carries 16 sails, one for each pipeline stage, in stage order.

export type Vec = [number, number, number];
/** A line between two points, with its width in model units. */
type Line = [Vec, Vec, number];

/** Triangles. Each vertex is x y z, normal x y z, u v, part. */
export interface Mesh {
  data: Float32Array<ArrayBuffer>;
  index: Uint16Array<ArrayBuffer>;
}

/** Sail parts are numbered 0 to 15. The rest of the ship starts here. */
export const PART = { hull: 100, deck: 101, flag: 102 } as const;
const STRIDE = 9;

const STATIONS = 16;

function normalize(v: Vec): Vec {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
}

const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

const clamp = (n: number, lo = 0, hi = 1): number => Math.min(hi, Math.max(lo, n));
const smooth = (a: number, b: number, n: number): number => {
  const t = clamp((n - a) / (b - a));
  return t * t * (3 - 2 * t);
};

const deckHeight = (t: number): number => 0.17 + 0.1 * (2 * t - 1) ** 2 + 0.05 * smooth(0.6, 1, t);

/** A point on the hull: t is stern to bow, u is keel to deck, side is -1 or 1. */
function hullPoint(t: number, u: number, side: number): Vec {
  const deck = deckHeight(t);
  const keel = -0.21 + 0.2 * smooth(0.84, 1, t) ** 1.6 + 0.12 * smooth(0.14, 0, t);
  const beam =
    t < 0.5 ? 0.25 * (1 - 0.42 * ((0.5 - t) * 2) ** 2.6) : 0.25 * (1 - ((t - 0.5) * 2) ** 2.5);
  const fullness = 0.42 + 0.9 * smooth(0.62, 1, t) + 0.75 * smooth(0.25, 0, t);
  const x = -1 + 2 * t + 0.17 * u * smooth(0.8, 1, t) - 0.12 * u * smooth(0.16, 0, t);
  return [x, keel + (deck - keel) * u, side * beam * Math.sin((u * Math.PI) / 2) ** fullness];
}

const MASTS = [
  { x: 0.02, top: 1.42, width: 0.44 },
  { x: 0.55, top: 1.28, width: 0.39 },
  { x: -0.52, top: 1.16, width: 0.34 },
] as const;
const TIERS = [
  { foot: 0.13, head: 0.4 },
  { foot: 0.42, head: 0.64 },
  { foot: 0.66, head: 0.82 },
  { foot: 0.84, head: 0.96 },
] as const;
const BRACE = 0.42;
const BOWSPRIT: Vec = [1.62, 0.53, 0];

type Grid = (u: number, v: number) => Vec;

function squareSail(mast: (typeof MASTS)[number], tier: (typeof TIERS)[number]): Grid {
  const base = deckHeight((mast.x + 1) / 2);
  const span = mast.top - base;
  const widthAt = (h: number): number => mast.width * (1 - 0.62 * h);
  return (u, v) => {
    const h = tier.head + (tier.foot - tier.head) * v;
    const half = widthAt(tier.head) + (widthAt(tier.foot) - widthAt(tier.head)) * v;
    const across = (u * 2 - 1) * half;
    const belly = 0.13 * Math.sin(Math.PI * u) ** 0.8 * Math.sin(Math.PI * (0.12 + 0.76 * v));
    const lift = 0.035 * v * Math.sin(Math.PI * u);
    const y = base + span * h + lift;
    return [
      mast.x + 0.02 + belly * Math.cos(BRACE) + across * Math.sin(BRACE),
      y,
      across * Math.cos(BRACE) - belly * Math.sin(BRACE),
    ];
  };
}

function triangleSail(peak: Vec, tack: Vec, clew: Vec): Grid {
  return (u, v) => {
    const lerp = (i: 0 | 1 | 2): number =>
      peak[i] + (tack[i] - peak[i]) * v + (clew[i] - tack[i]) * v * u;
    return [lerp(0), lerp(1), lerp(2) + 0.1 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v)];
  };
}

function buildSails(): Grid[] {
  const square = TIERS.flatMap((tier) => MASTS.map((mast) => squareSail(mast, tier)));
  const spanker = triangleSail([-0.55, 0.86, 0], [-0.57, 0.31, 0], [-1.2, 0.36, 0.1]);
  const jibs = [
    triangleSail([0.62, 0.86, 0], [1.2, 0.41, 0], [0.76, 0.36, 0.08]),
    triangleSail([0.62, 1.04, 0], [1.4, 0.47, 0], [0.94, 0.44, 0.09]),
    triangleSail([0.6, 1.2, 0], [1.6, 0.53, 0], [1.14, 0.52, 0.1]),
  ];
  return [...square.slice(0, 6), jibs[0], spanker, ...square.slice(6), jibs[1], jibs[2]] as Grid[];
}

const SAILS = buildSails();
export const SAIL_COUNT = SAILS.length;


/** The middle of each sail, for the labels that name it. */
export const SAIL_CENTRES: Vec[] = SAILS.map((grid) => grid(0.33, 0.55));

type Surface = (u: number, v: number) => Vec;

/** Writes a grid of points into the mesh, with normals taken from the surface itself. */
function patch(out: number[], index: number[], at: Surface, cols: number, rows: number, part: number): void {
  const first = out.length / STRIDE;
  const e = 0.004;
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      const [u, v] = [c / cols, r / rows];
      // Step inward from the edges, where a triangular sail pinches to a point.
      const [iu, iv] = [clamp(u, 0.02, 0.98), clamp(v, 0.02, 0.98)];
      const n = normalize(
        cross(sub(at(iu + e, iv), at(iu - e, iv)), sub(at(iu, iv + e), at(iu, iv - e))),
      );
      out.push(...at(u, v), ...n, u, v, part);
      if (c < cols && r < rows) {
        const a = first + r * (cols + 1) + c;
        index.push(a, a + 1, a + cols + 1, a + 1, a + cols + 2, a + cols + 1);
      }
    }
  }
}

const mesh = (out: number[], index: number[]): Mesh => ({
  data: new Float32Array(out),
  index: new Uint16Array(index),
});

/** The sails, each let down as far as `set` says: 0 is furled and 1 is full. */
export function sailMesh(set: readonly number[]): Mesh {
  const out: number[] = [];
  const index: number[] = [];
  SAILS.forEach((grid, i) => {
    const amount = Math.max(0.001, clamp(set[i] ?? 0));
    patch(out, index, (u, v) => grid(u, v * amount), 14, 8, i);
  });
  return mesh(out, index);
}

export function hullMesh(): Mesh {
  const out: number[] = [];
  const index: number[] = [];
  for (const side of [-1, 1]) patch(out, index, (u, v) => hullPoint(u, v, side), 48, 12, PART.hull);
  patch(out, index, (u, v) => [hullPoint(0, v, 1)[0], hullPoint(0, v, 1)[1], hullPoint(0, v, 1)[2] * (1 - 2 * u)], 4, 8, PART.hull);
  patch(out, index, (u, v) => {
    const [x, y, z] = hullPoint(u, 0.95, 1);
    return [x, y, z * (1 - 2 * v)];
  }, 32, 2, PART.deck);
  for (const m of MASTS) {
    const long = m === MASTS[0] ? 0.42 : 0.2;
    patch(out, index, (u, v) => [m.x - 0.01 - u * long, m.top + 0.05 - v * 0.055 * (1 - u * 0.8), 0], 12, 1, PART.flag);
  }
  return mesh(out, index);
}

function rigLines(): Line[] {
  const lines: Line[] = [];
  for (const mast of MASTS) {
    const base = deckHeight((mast.x + 1) / 2);
    lines.push([[mast.x, base - 0.05, 0], [mast.x, mast.top + 0.06, 0], 0.016]);
    for (const tier of TIERS) {
      const h = base + (mast.top - base) * tier.head;
      const half = mast.width * (1 - 0.62 * tier.head) * 1.06;
      const [s, c] = [Math.sin(BRACE) * half, Math.cos(BRACE) * half];
      lines.push([[mast.x - s, h, -c], [mast.x + s, h, c], 0.009]);
    }
    for (const side of [-1, 1]) {
      for (const dx of [-0.13, -0.06, 0.01]) {
        const t = (mast.x + dx + 1) / 2;
        const foot = hullPoint(t, 1, side);
        lines.push([foot, [mast.x, base + (mast.top - base) * 0.66, 0], 0.003]);
      }
    }
  }
  lines.push([hullPoint(0.94, 1, 1).map((n, i) => (i === 2 ? 0 : n)) as Vec, BOWSPRIT, 0.014]);
  lines.push([[0.55, 1.24, 0], BOWSPRIT, 0.003], [[0.02, 1.4, 0], [0.55, 1.1, 0], 0.003]);
  lines.push([[-0.52, 1.12, 0], [0.02, 1.0, 0], 0.003], [[-0.52, 1.1, 0], [-1.08, 0.33, 0], 0.003]);
  lines.push([[-0.54, 0.31, 0], [-1.24, 0.36, 0.1], 0.009]);
  return lines;
}

/** Rope ladders between the shrouds. */
function ratlines(): Line[] {
  return MASTS.flatMap((mast) => {
    const base = deckHeight((mast.x + 1) / 2);
    const peak: Vec = [mast.x, base + (mast.top - base) * 0.66, 0];
    return [-1, 1].flatMap((side) => {
      const [aft, fore] = [-0.13, 0.01].map((dx) => hullPoint((mast.x + dx + 1) / 2, 1, side)) as [Vec, Vec];
      const up = (from: Vec, k: number): Vec => [0, 1, 2].map((i) => (from[i] ?? 0) + ((peak[i] ?? 0) - (from[i] ?? 0)) * k) as Vec;
      return Array.from({ length: 12 }, (_, i): Line => [up(aft, i / 14), up(fore, i / 14), 0.002]);
    });
  });
}

/** The frames below the waterline, as on a naval architect's lines plan. */
function frameLines(): Line[] {
  const lines: Line[] = [];
  const trace = (points: Vec[], width: number): void => {
    points.slice(1).forEach((p, i) => lines.push([points[i] as Vec, p, width]));
  };
  const steps = Array.from({ length: 11 }, (_, i) => i / 10);
  const along = Array.from({ length: 41 }, (_, i) => i / 40);
  for (const side of [-1, 1]) {
    for (let i = 0; i <= STATIONS; i++) trace(steps.map((u) => hullPoint(i / STATIONS, u * 0.75, side)), 0.0036);
    for (const u of [0, 0.12, 0.26, 0.42, 0.58]) trace(along.map((t) => hullPoint(t, u, side)), u ? 0.0028 : 0.009);
  }
  return lines;
}

/** Each line becomes a flat ribbon. A vertex is both ends, then which end, which side, and width. */
function ribbons(lines: Line[]): Mesh {
  const out: number[] = [];
  const index: number[] = [];
  lines.forEach(([a, b, width], i) => {
    for (const [end, side] of [[0, -1], [0, 1], [1, -1], [1, 1]] as const) out.push(...a, ...b, end, side, width);
    const n = i * 4;
    index.push(n, n + 1, n + 2, n + 1, n + 3, n + 2);
  });
  return mesh(out, index);
}

export const rigMesh = (): Mesh => ribbons([...rigLines(), ...ratlines()]);
export const frameMesh = (): Mesh => ribbons(frameLines());

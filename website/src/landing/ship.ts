// A small software 3D renderer for the landing page's ship. No library, no external asset.
// Model space: x runs stern to bow, y is up with the waterline at 0, z is beam.
// The ship carries 16 sails, one for each pipeline stage, in stage order.

type Vec = [number, number, number];
type Rgb = [number, number, number];

interface Face {
  points: Vec[];
  color: Rgb;
  shadow?: Rgb;
  /** 0 is flat colour, 1 is full light and shade. */
  shade: number;
  /** Wound so the normal points outward, and skipped when it points away from the viewer. */
  solid?: boolean;
}

export interface View {
  /** Screen position of the ship's centre at the waterline, in CSS pixels. */
  cx: number;
  cy: number;
  /** Pixels for one model unit. The hull is about two units long. */
  size: number;
  yaw: number;
  pitch: number;
  roll: number;
}

export interface Look {
  sail: Rgb;
  /** What white and signal sails turn toward on their dark side. */
  sailShadow: Rgb;
  signalShadow: Rgb;
  signal: Rgb;
  hull: Rgb;
  rig: string;
  sea: string;
  crest: string;
  xray: string;
  /** The sun or moon behind the ship. */
  disc: string;
}

export interface Scene {
  view: View;
  look: Look;
  /** How far each of the 16 sails is set, from 0 (furled) to 1 (full). */
  set: readonly number[];
  /** Sails drawn in the signal colour. */
  signal: readonly boolean[];
  time: number;
}

const STATIONS = 16;
const PLANKS = 7;
const LIGHT = normalize([0.35, 0.75, -0.6]);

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

const hullCache = new Map<Look, Map<number, Face[]>>();

/** The hull never changes shape, so each look and level of detail is built once. */
function hullFaces(look: Look, detail: number): Face[] {
  const levels = hullCache.get(look) ?? new Map<number, Face[]>();
  hullCache.set(look, levels);
  const faces = levels.get(detail) ?? buildHull(look, STATIONS * detail);
  levels.set(detail, faces);
  return faces;
}

function buildHull(look: Look, stations: number): Face[] {
  const faces: Face[] = [];
  const stripe: Rgb = look.sail;
  for (const side of [-1, 1]) {
    for (let i = 0; i < stations; i++) {
      for (let j = 0; j < PLANKS; j++) {
        const t0 = i / stations;
        const t1 = (i + 1) / stations;
        const u0 = 0.2 + (0.8 * j) / PLANKS;
        const u1 = 0.2 + (0.8 * (j + 1)) / PLANKS;
        const [from, to] = side > 0 ? [t0, t1] : [t1, t0];
        faces.push({
          solid: true,
          points: [
            hullPoint(from, u0, side),
            hullPoint(to, u0, side),
            hullPoint(to, u1, side),
            hullPoint(from, u1, side),
          ],
          color: j === PLANKS - 2 ? stripe : look.hull,
          shade: j === PLANKS - 2 ? 0.35 : 0.8,
        });
      }
    }
  }
  for (let i = 0; i < STATIONS; i++) {
    const [t0, t1] = [i / STATIONS, (i + 1) / STATIONS];
    faces.push({
      points: [hullPoint(t0, 0.97, -1), hullPoint(t1, 0.97, -1), hullPoint(t1, 0.97, 1), hullPoint(t0, 0.97, 1)],
      color: look.signal,
      shade: 0.5,
    });
  }
  faces.push({
    points: [0.45, 0.7, 1].flatMap((u) => [hullPoint(0, u, 1)]).concat([1, 0.7, 0.45].map((u) => hullPoint(0, u, -1))),
    color: look.hull,
    shade: 0.8,
  });
  return faces;
}

function sailFaces(scene: Scene, detail: number): Face[] {
  const faces: Face[] = [];
  const [cols, rows] = detail > 1 ? [10, 6] : [6, 4];
  SAILS.forEach((grid, index) => {
    const amount = clamp(scene.set[index] ?? 0);
    if (amount < 0.02) return;
    const { look } = scene;
    const color = scene.signal[index] ? look.signal : look.sail;
    const shadow = scene.signal[index] ? look.signalShadow : look.sailShadow;
    const flutter = Math.sin(scene.time * 1.3 + index) * 0.006;
    const at = (c: number, r: number): Vec => {
      const p = grid(c / cols, (r / rows) * amount);
      return [p[0] + flutter * Math.sin((Math.PI * c) / cols), p[1], p[2]];
    };
    const points = Array.from({ length: (cols + 1) * (rows + 1) }, (_, i) =>
      at(i % (cols + 1), Math.floor(i / (cols + 1))),
    );
    const point = (c: number, r: number): Vec => points[r * (cols + 1) + c] ?? at(c, r);
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        faces.push({
          points: [point(c, r), point(c + 1, r), point(c + 1, r + 1), point(c, r + 1)],
          color,
          shadow,
          shade: 1,
        });
      }
    }
  });
  return faces;
}

function rigLines(): [Vec, Vec, number][] {
  const lines: [Vec, Vec, number][] = [];
  for (const mast of MASTS) {
    const base = deckHeight((mast.x + 1) / 2);
    lines.push([[mast.x, base - 0.05, 0], [mast.x, mast.top, 0], 0.016]);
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

const RIG = rigLines();

class Projector {
  private readonly m: number[];
  constructor(private readonly view: View) {
    const [cy, sy] = [Math.cos(view.yaw), Math.sin(view.yaw)];
    const [cp, sp] = [Math.cos(view.pitch), Math.sin(view.pitch)];
    const [cr, sr] = [Math.cos(view.roll), Math.sin(view.roll)];
    // Roll about the ship's long axis, then yaw, then pitch toward the viewer.
    this.m = [cr, sr, cy, sy, cp, sp];
  }
  turn([x, y, z]: Vec): Vec {
    const [cr, sr, cy, sy, cp, sp] = this.m as [number, number, number, number, number, number];
    const y1 = y * cr - z * sr;
    const z1 = y * sr + z * cr;
    const x2 = x * cy + z1 * sy;
    const z2 = -x * sy + z1 * cy;
    return [x2, y1 * cp - z2 * sp, y1 * sp + z2 * cp];
  }
  screen([x, y, z]: Vec): [number, number] {
    const f = (5.2 / (5.2 + z)) * this.view.size;
    return [this.view.cx + x * f, this.view.cy - y * f];
  }
}

function paint([r, g, b]: Rgb, light: number): string {
  const k = clamp(light, 0, 1.15);
  return `rgb(${Math.min(255, r * k) | 0},${Math.min(255, g * k) | 0},${Math.min(255, b * k) | 0})`;
}

function mix(from: Rgb, to: Rgb, amount: number): string {
  const [r, g, b] = [0, 1, 2].map((i) => {
    const start = from[i] ?? 0;
    return Math.round(start + ((to[i] ?? 0) - start) * amount);
  });
  return `rgb(${r},${g},${b})`;
}

function drawFaces(ctx: CanvasRenderingContext2D, faces: readonly Face[], p: Projector): void {
  const ready = faces.map((face) => {
    const pts = face.points.map((v) => p.turn(v));
    const depth = pts.reduce((sum, v) => sum + v[2], 0) / pts.length;
    return { face, pts, depth };
  });
  ready.sort((a, b) => b.depth - a.depth);
  for (const { face, pts } of ready) {
    const [a, b, c, d] = pts as [Vec, Vec, Vec, Vec];
    // The diagonals give a usable normal even where a triangular sail pinches to a point.
    const [p1, q1] = [sub(c, a), sub(d, b)];
    const n = normalize(cross(p1, q1));
    if (face.solid && n[2] > 0.02) continue;
    const facing = n[2] > 0 ? -1 : 1;
    const lit = (n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2]) * facing;
    const color = face.shadow
      ? mix(face.shadow, face.color, smooth(-0.35, 0.75, lit))
      : paint(face.color, 1 - face.shade * (0.42 - 0.52 * lit));
    ctx.beginPath();
    for (const v of pts) ctx.lineTo(...p.screen(v));
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineWidth = 0.7;
    ctx.fill();
    ctx.stroke();
  }
}

function drawRig(ctx: CanvasRenderingContext2D, scene: Scene, p: Projector): void {
  ctx.strokeStyle = scene.look.rig;
  ctx.lineCap = "round";
  for (const [from, to, width] of RIG) {
    ctx.lineWidth = Math.max(0.6, width * scene.view.size);
    ctx.beginPath();
    ctx.moveTo(...p.screen(p.turn(from)));
    ctx.lineTo(...p.screen(p.turn(to)));
    ctx.stroke();
  }
}

/** The frames below the waterline, drawn as a naval architect's lines plan. */
function drawFrames(ctx: CanvasRenderingContext2D, scene: Scene, p: Projector): void {
  ctx.strokeStyle = scene.look.xray;
  const trace = (points: Vec[], width: number): void => {
    ctx.lineWidth = width;
    ctx.beginPath();
    for (const v of points) ctx.lineTo(...p.screen(p.turn(v)));
    ctx.stroke();
  };
  const steps = Array.from({ length: 11 }, (_, i) => i / 10);
  for (let i = 0; i <= STATIONS; i++) {
    for (const side of [-1, 1]) trace(steps.map((u) => hullPoint(i / STATIONS, u * 0.75, side)), 1.1);
  }
  const along = Array.from({ length: 41 }, (_, i) => i / 40);
  for (const u of [0, 0.12, 0.26, 0.42, 0.58]) {
    for (const side of [-1, 1]) trace(along.map((t) => hullPoint(t, u, side)), u === 0 ? 2.4 : 0.8);
  }
}

const swell = (x: number, time: number, row: number): number =>
  Math.sin(x * 0.011 + time * 0.7 + row * 1.7) * 4 + Math.sin(x * 0.023 - time * 0.5 + row) * 2.2;

function seaPath(ctx: CanvasRenderingContext2D, w: number, y: number, time: number, row: number): void {
  ctx.beginPath();
  for (let x = -10; x <= w + 10; x += 12) ctx.lineTo(x, y + swell(x, time, row));
}

function drawSea(ctx: CanvasRenderingContext2D, scene: Scene, w: number, h: number): void {
  seaPath(ctx, w, scene.view.cy, scene.time, 0);
  ctx.lineTo(w + 10, h + 10);
  ctx.lineTo(-10, h + 10);
  ctx.closePath();
  ctx.fillStyle = scene.look.sea;
  ctx.fill();
}

function drawCrests(ctx: CanvasRenderingContext2D, scene: Scene, w: number, h: number): void {
  ctx.strokeStyle = scene.look.crest;
  let y = scene.view.cy;
  for (let row = 0; y < h + 12; row++) {
    ctx.lineWidth = 1 + row * 0.22;
    ctx.globalAlpha = Math.max(0.12, 1 - row * 0.09);
    seaPath(ctx, w, y, scene.time, row);
    ctx.stroke();
    y += 13 + row * 5;
  }
  ctx.globalAlpha = 1;
}

export function drawShip(ctx: CanvasRenderingContext2D, scene: Scene, w: number, h: number): void {
  const p = new Projector(scene.view);
  ctx.lineJoin = "round";
  const { cx, cy, size } = scene.view;
  ctx.fillStyle = scene.look.disc;
  ctx.beginPath();
  ctx.arc(cx + size * 0.08, cy - size * 0.62, size * 0.98, 0, Math.PI * 2);
  ctx.fill();
  drawRig(ctx, scene, p);
  // Small ships, on phones, get fewer faces. Nobody can see the difference at that size.
  const detail = size > 190 ? 2 : 1;
  drawFaces(ctx, [...hullFaces(scene.look, detail), ...sailFaces(scene, detail)], p);
  drawSea(ctx, scene, w, h);
  ctx.save();
  seaPath(ctx, w, scene.view.cy, scene.time, 0);
  ctx.lineTo(w + 10, h + 10);
  ctx.lineTo(-10, h + 10);
  ctx.clip();
  drawFrames(ctx, scene, p);
  ctx.restore();
  drawCrests(ctx, scene, w, h);
}

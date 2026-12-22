// The light and weather for each part of the page. Every value blends into the next as you scroll.

type Rgb = [number, number, number];
const hex = (s: string): Rgb => [1, 3, 5].map((i) => Number.parseInt(s.slice(i, i + 2), 16) / 255) as Rgb;

const dawn = {
  top: hex("#ff5a2b"),
  bottom: hex("#ff9a5c"),
  disc: hex("#ffc48a"),
  cloud: hex("#ff7d49"),
  far: hex("#d9481d"),
  mid: hex("#7c3420"),
  sea: hex("#0a2f2a"),
  deep: hex("#041814"),
  crest: hex("#3d7c6e"),
  foam: hex("#ffe9da"),
  sail: hex("#fffaf4"),
  sailShade: hex("#f0875a"),
  signal: hex("#ffb05c"),
  signalShade: hex("#dc5a28"),
  hull: hex("#173a34"),
  hullShade: hex("#061512"),
  rig: hex("#0d211d"),
  xray: hex("#ff7a50"),
  stars: [0],
  clouds: [0.8],
  swell: [1],
  storm: [0],
  rain: [0],
  glint: [1],
};
export type Mood = typeof dawn;

const night: Mood = {
  ...dawn,
  top: hex("#04171a"),
  bottom: hex("#0c3b36"),
  disc: hex("#cfe4da"),
  cloud: hex("#0f3f39"),
  far: hex("#0d3f38"),
  mid: hex("#093029"),
  sea: hex("#06231f"),
  deep: hex("#020d0b"),
  crest: hex("#2a6a5d"),
  foam: hex("#cfe4da"),
  sail: hex("#f3faf6"),
  sailShade: hex("#5b9486"),
  signal: hex("#ff6a3a"),
  signalShade: hex("#a42f0e"),
  hull: hex("#f4511f"),
  hullShade: hex("#8a2508"),
  rig: hex("#8fb5a9"),
  xray: hex("#4fa592"),
  stars: [1],
  clouds: [0.45],
  glint: [0.8],
};

const storm: Mood = {
  ...night,
  top: hex("#101a1c"),
  bottom: hex("#33504e"),
  disc: hex("#4a6865"),
  cloud: hex("#1b2b2d"),
  far: hex("#23403e"),
  mid: hex("#15302e"),
  sea: hex("#0a2422"),
  crest: hex("#5b8a82"),
  foam: hex("#e6f3ed"),
  stars: [0],
  clouds: [2.1],
  storm: [1],
  rain: [1],
  glint: [0],
};

const morning: Mood = {
  ...dawn,
  top: hex("#a9d3c5"),
  bottom: hex("#eef7f2"),
  disc: hex("#ff6a3a"),
  cloud: hex("#ffffff"),
  far: hex("#8fc0b1"),
  mid: hex("#4f8d7e"),
  sea: hex("#0e4239"),
  deep: hex("#041814"),
  crest: hex("#5fa595"),
  foam: hex("#ffffff"),
  sail: hex("#ffffff"),
  sailShade: hex("#7fb3a4"),
  hull: hex("#1c4a42"),
  rig: hex("#123a33"),
  clouds: [1],
  glint: [0.9],
};

export const MOODS = { dawn, night, storm, morning };
export type MoodName = keyof typeof MOODS;

export function blend(a: Mood, b: Mood, t: number): Mood {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const out = {} as Record<string, number[]>;
  for (const key of Object.keys(a) as (keyof Mood)[]) {
    out[key] = a[key].map((n, i) => n + ((b[key][i] ?? n) - n) * t);
  }
  return out as unknown as Mood;
}

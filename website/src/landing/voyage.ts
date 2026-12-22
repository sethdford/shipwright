// Moves one ship through the whole page: dawn, night, storm, morning and dawn again.
// Sections marked data-mood let the sea show through. The rest cover it.
import type { Attack } from "./attacks";
import { SAIL_COUNT } from "./model";
import { blend, type Mood, MOODS, type MoodName } from "./moods";
import { type Consort, type Frame, Sea, sailAt, type Ship, surface } from "./sea";
import { Battle } from "./shots";

const clamp = (n: number, lo = 0, hi = 1): number => Math.min(hi, Math.max(lo, n));
const ease = (t: number): number => t * t * (3 - 2 * t);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const calm = matchMedia("(prefers-reduced-motion: reduce)");

interface Pose {
  x: number;
  y: number;
  size: number;
  yaw: number;
  sun: [number, number, number];
}
interface Scene {
  name: string;
  mood: MoodName;
  el: HTMLElement;
  /** An element whose bottom edge is the waterline, so the sea scrolls with the page. */
  line: HTMLElement | null;
}
/** Which sails are up, and which glow, chosen by the part of the page being read. */
export type Rigging = () => { up: (i: number) => boolean; glow: (i: number) => boolean; labels: number[]; progress: number };

const CONSORTS = [
  { x: -1.75, rise: 0.2, size: 0.46, yaw: 0.5, haze: 0.42 },
  { x: 1.2, rise: 0.24, size: 0.38, yaw: 0.72, haze: 0.55 },
  { x: -3.1, rise: 0.3, size: 0.27, yaw: 0.42, haze: 0.68 },
  { x: -0.55, rise: 0.33, size: 0.23, yaw: 0.6, haze: 0.74 },
  { x: -4.1, rise: 0.37, size: 0.17, yaw: 0.55, haze: 0.82 },
  { x: 0.45, rise: 0.4, size: 0.14, yaw: 0.66, haze: 0.86 },
];

export class Voyage {
  private readonly sea: Sea;
  private readonly scenes: Scene[];
  private readonly battle = new Battle();
  private readonly labels: HTMLElement[];
  private readonly set = Array.from({ length: SAIL_COUNT }, () => 0);
  private readonly signals = Array.from({ length: SAIL_COUNT }, () => 0);
  private readonly lean = { x: 0, toX: 0, drag: 0, toDrag: 0 };
  private ship: Ship = { x: 0, y: 0, size: 1, yaw: 0, roll: 0, pitch: 0 };
  private waterline = 0;
  private frame = 0;
  private last = 0;
  private born = 0;
  private slow = 0;
  private stalls = 0;
  private scale = Math.min(devicePixelRatio || 1, 2);

  constructor(canvas: HTMLCanvasElement, private readonly rigging: Rigging) {
    this.sea = new Sea(canvas);
    if (this.sea.software) this.scale = 0.75;
    this.scenes = [...document.querySelectorAll<HTMLElement>("[data-mood]")].map((el) => ({
      name: el.id || el.className,
      mood: el.dataset.mood as MoodName,
      el,
      line: el.querySelector<HTMLElement>("[data-waterline]"),
    }));
    this.labels = [...document.querySelectorAll<HTMLElement>("[data-sail-label]")];
    addEventListener("scroll", this.wake, { passive: true });
    addEventListener("resize", this.wake);
    document.addEventListener("visibilitychange", this.wake);
    calm.addEventListener("change", this.wake);
    addEventListener("pointermove", (e) => {
      if (e.pointerType === "mouse") this.lean.toX = e.clientX / innerWidth - 0.5;
    }, { passive: true });
    this.wake();
  }

  /** Still pictures, drawn as you scroll: for people who ask for less motion, and machines that can't keep up. */
  get quiet(): boolean {
    return calm.matches || this.sea.software || this.stalls > 4;
  }

  readonly wake = (): void => {
    if (!this.frame && !document.hidden) this.frame = requestAnimationFrame(this.tick);
  };

  turnBy(amount: number): void {
    this.lean.toDrag += amount;
    this.wake();
  }

  /** Returns how long until it lands, in seconds. */
  fire(kind: Attack, from?: [number, number]): number {
    if (this.quiet) return 0;
    this.wake();
    return this.battle.fire(kind, this.ship, from);
  }

  private readonly tick = (now: number): void => {
    this.frame = 0;
    if (!this.sea.ready()) {
      this.wake();
      return;
    }
    const first = !this.born;
    if (first) this.born = now;
    const gap = this.last ? (now - this.last) / 1000 : 0.016;
    const drawn = this.draw(now, first ? 0.016 : Math.min(0.05, gap));
    if (first) document.documentElement.classList.add("afloat");
    this.pace(gap);
    this.last = drawn && !this.quiet ? now : 0;
    if (drawn && !this.quiet) this.wake();
  };

  /** Draws fewer pixels when the graphics card can't keep up, and stops moving when that isn't enough. */
  private pace(gap: number): void {
    if (!this.quiet) this.stalls = gap > 0.08 && gap < 1 ? this.stalls + 1 : 0;
    this.slow = gap > 0.028 && gap < 1 ? this.slow + 1 : Math.max(0, this.slow - 0.5);
    if (this.slow < 12 || this.scale <= 0.6) return;
    this.scale = Math.max(0.6, this.scale * 0.75);
    this.slow = 0;
  }

  private draw(now: number, dt: number): boolean {
    const [w, h] = [document.documentElement.clientWidth, innerHeight];
    const seen = this.scenes.map((s) => ({ s, box: s.el.getBoundingClientRect() })).filter(({ box }) => box.top < h && box.bottom > 0);
    const front = seen.at(-1);
    if (!front) return false;
    const back = seen.at(-2);
    const joined = back && Math.abs(back.box.bottom - front.box.top) < 2;
    const t = joined ? ease(clamp((h * 0.96 - front.box.top) / (h * 0.66))) : 1;
    const rig = this.rigging();
    const [to, from] = [this.pose(front.s, w, h, rig.progress), back && joined ? this.pose(back.s, w, h, rig.progress) : undefined];
    const pose = from ? this.between(from, to, t) : to;
    const mood = from && back ? blend(MOODS[back.s.mood], MOODS[front.s.mood], t) : MOODS[front.s.mood];
    const time = this.quiet ? 8 : now / 1000;

    const waves = { mood, surges: this.battle.surges(this.ship), time };
    this.steer(pose, waves, dt);
    this.trim(rig, front.s.name === "stages" || back?.s.name === "stages", now, dt);
    this.battle.step(dt, this.ship, waves);
    const frame: Frame = {
      ...waves,
      ship: this.ship,
      consorts: front.s.name === "fleet" ? this.fleet(pose, waves) : [],
      sun: pose.sun,
      set: this.set,
      signals: this.signals,
      flash: this.battle.flash,
      bolt: this.battle.bolt,
      dots: this.battle.list(),
      reach: this.reach(front.s.name),
    };
    this.sea.render(frame, w, h, w * h > 3_000_000 ? Math.min(this.scale, 1.5) : this.scale);
    this.name(rig.labels, front.s.name === "stages" && t > 0.9 && w > 900);
    return true;
  }

  /** How far down the wave lines go. They stop short of any words set in the water. */
  private reach(name: string): number {
    if (name === "fleet") return 190;
    if ((name === "stages" || name === "sink") && innerWidth <= 900) return 90;
    return name === "hero" || name === "stages" || name === "sink" ? 900 : 130;
  }

  private pose(scene: Scene, w: number, h: number, progress: number): Pose {
    const wide = w > 900;
    const line = scene.line?.getBoundingClientRect();
    const y = line?.bottom ?? 0;
    if (scene.name === "stages") {
      const size = wide ? Math.min(w * 0.2, h * 0.46) : Math.min(w * 0.3, h * 0.24);
      const [x, at] = [w * (wide ? 0.71 : 0.48), h * (wide ? 0.8 : 0.4)];
      return { x, y: at, size, yaw: -0.4 + progress * 1.2, sun: [x + size * (1.1 - progress * 2), at - size * (0.9 + 0.35 * Math.sin(progress * 3.1)), size * 0.62] };
    }
    if (scene.name === "sink" && line) {
      const size = Math.min(line.width * (wide ? 0.27 : 0.32), line.height * 0.58);
      const x = line.left + line.width * (wide ? 0.55 : 0.48);
      return { x, y, size, yaw: 0.42, sun: [x + size, y - size * 1.2, size * 0.5] };
    }
    if (scene.name === "fleet") {
      const size = wide ? Math.min(w * 0.17, h * 0.36) : w * 0.27;
      const x = w * (wide ? 0.68 : 0.56);
      return { x, y, size, yaw: 0.55, sun: [w * 0.3, y - size * 0.75, size * 0.42] };
    }
    if (line) {
      const size = wide ? Math.min(w * 0.18, h * 0.4) : w * 0.3;
      const x = w * (wide ? 0.69 : 0.47);
      return { x, y, size, yaw: 0.52, sun: [x + size * 0.08, y - size * 0.62, size * 0.98] };
    }
    const size = wide ? Math.min(w * 0.19, h * 0.48) : Math.min(w * 0.32, h * 0.22);
    const [x, at] = [w * (wide ? 0.67 : 0.45), h * (wide ? 0.82 : 0.86)];
    return { x, y: at, size, yaw: 0.62, sun: [x + size * 0.02, at - size * 0.66, size * 1.02] };
  }

  private between(a: Pose, b: Pose, t: number): Pose {
    return {
      x: lerp(a.x, b.x, t),
      y: lerp(a.y, b.y, t),
      size: lerp(a.size, b.size, t),
      yaw: lerp(a.yaw, b.yaw, t),
      sun: [0, 1, 2].map((i) => lerp(a.sun[i] ?? 0, b.sun[i] ?? 0, t)) as Pose["sun"],
    };
  }

  /** Puts the ship on the water: it rises with the swell and leans with its slope. */
  private steer(pose: Pose, waves: Pick<Frame, "mood" | "surges" | "time">, dt: number): void {
    const k = this.quiet ? 1 : Math.min(1, dt * 4);
    this.lean.x += (this.lean.toX - this.lean.x) * k;
    this.lean.drag += (this.lean.toDrag - this.lean.drag) * k;
    const { x, y, size } = pose;
    const [aft, mid, fore] = [-0.7, 0, 0.7].map((d) => surface(waves, x + d * size)) as [number, number, number];
    this.ship = {
      x,
      y: y + (aft + mid * 2 + fore) / 4,
      size,
      yaw: pose.yaw + this.lean.drag - this.lean.x * 0.22,
      roll: 0.03 + Math.sin(waves.time * 0.6) * 0.025 + Math.atan2(aft - fore, size * 1.4) * 0.6 + this.battle.roll,
      pitch: -0.05,
    };
    this.waterline = y;
  }

  private trim(rig: ReturnType<Rigging>, voyaging: boolean, now: number, dt: number): void {
    const age = (now - this.born) / 1000;
    for (let i = 0; i < SAIL_COUNT; i++) {
      const hoisted = this.quiet || age > 0.15 + i * 0.07;
      const goal = voyaging ? Number(rig.up(i)) : Number(hoisted);
      const glow = voyaging ? Number(rig.glow(i)) : 0;
      const k = this.quiet ? 1 : Math.min(1, dt * (3.2 + (i % 3) * 0.7));
      this.set[i] = lerp(this.set[i] ?? 0, goal, k);
      this.signals[i] = lerp(this.signals[i] ?? 0, glow, k);
    }
  }

  private fleet(pose: Pose, waves: Pick<Frame, "mood" | "surges" | "time">): Consort[] {
    return CONSORTS.map((c, i) => {
      const x = pose.x + c.x * pose.size + Math.sin(waves.time * 0.05 + i) * 8;
      return {
        x,
        y: this.waterline - c.rise * pose.size + Math.sin(waves.time * 0.8 + i * 2) * 1.6,
        size: c.size * pose.size,
        yaw: c.yaw - this.lean.x * 0.1,
        roll: Math.sin(waves.time * 0.6 + i) * 0.03,
        pitch: -0.05,
        haze: c.haze,
      };
    });
  }

  /** Pins each stage's name to its sail. */
  private name(shown: number[], on: boolean): void {
    this.labels.forEach((label, i) => {
      const show = on && shown.includes(i) && (this.set[i] ?? 0) > 0.6;
      label.toggleAttribute("data-on", show);
      if (!show) return;
      const [x, y] = sailAt(this.ship, i);
      label.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%)`;
    });
  }
}

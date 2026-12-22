// What happens when you try to sink the ship. Each attack has its own weather or weapon.
import type { Attack } from "./attacks";
import { surface, type Frame, type Ship, type Surge } from "./sea";

type Rgb = [number, number, number];
const FOAM: Rgb = [0.93, 0.98, 0.95];
const HOT: Rgb = [1, 0.42, 0.2];
const IRON: Rgb = [0.03, 0.07, 0.06];

interface Dot {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  grow: number;
  age: number;
  life: number;
  color: Rgb;
  ring: boolean;
  fall: number;
}
interface Shot {
  kind: Attack;
  age: number;
  from: [number, number];
  /** Where on the ship it lands, as an offset in model units, so it still hits as the ship moves. */
  aim: [number, number];
  hit: boolean;
}

const FLIGHT: Record<Attack, number> = { ball: 0.85, torpedo: 1.1, lightning: 0.35, waves: 1.25, breaker: 1.25 };
const spread = (n: number): number => (Math.random() - 0.5) * 2 * n;

export class Battle {
  private readonly dots: Dot[] = [];
  private shots: Shot[] = [];
  private heel = 0;
  private spin = 0;
  flash = 0;
  bolt: [number, number, number] = [0, 0, 0];
  /** Extra roll from being hit. The ship always rights itself. */
  get roll(): number {
    return this.heel;
  }
  get busy(): boolean {
    return this.shots.length > 0 || this.dots.length > 0 || Math.abs(this.heel) + Math.abs(this.spin) > 0.004;
  }

  fire(kind: Attack, ship: Ship, from?: [number, number]): number {
    const side = kind === "torpedo" ? -0.35 : -0.55;
    this.shots.push({
      kind,
      age: 0,
      from: from ?? [ship.x - ship.size * 2.6, ship.y - ship.size * 0.5],
      aim: [side + spread(0.15), kind === "torpedo" ? -0.14 : 0.16],
      hit: false,
    });
    return FLIGHT[kind];
  }

  private add(dot: Partial<Dot> & Pick<Dot, "x" | "y">): void {
    if (this.dots.length > 420) this.dots.shift();
    this.dots.push({
      vx: 0, vy: 0, size: 4, grow: 0, age: 0, life: 1, color: FOAM, ring: false, fall: 0, ...dot,
    });
  }
  private splash(x: number, y: number, power: number): void {
    for (let i = 0; i < 46 * power; i++) {
      this.add({
        x: x + spread(16), y, vx: spread(130 * power), vy: -(120 + Math.random() * 330) * power,
        size: 2 + Math.random() * 7, life: 0.7 + Math.random() * 0.7, fall: 720,
      });
    }
  }
  private strike(x: number, y: number, size: number): void {
    this.add({ x, y, size: 10, grow: size * 1.7, life: 0.55, color: HOT, ring: true });
    this.add({ x, y, size: 10, grow: size * 1.1, life: 0.75, color: FOAM, ring: true });
    for (let i = 0; i < 26; i++) {
      this.add({
        x, y, vx: spread(330), vy: spread(300) - 90, size: 2 + Math.random() * 5,
        life: 0.35 + Math.random() * 0.5, color: i % 3 ? HOT : FOAM, fall: 500,
      });
    }
  }

  private land(shot: Shot, x: number, y: number, ship: Ship): void {
    shot.hit = true;
    if (shot.kind === "ball") {
      this.strike(x, y, ship.size);
      const away = Math.sign(shot.from[0] - ship.x) || -1;
      this.add({ x, y, vx: away * 330, vy: -420, size: 17, life: 2.2, color: IRON, fall: 900 });
      this.spin += 0.55 * -away;
    } else if (shot.kind === "torpedo") {
      this.strike(x, y, ship.size * 0.9);
      this.splash(x, ship.y, 1.15);
      this.spin += 0.6;
    } else if (shot.kind === "lightning") {
      this.strike(x, y, ship.size * 0.6);
      this.spin += 0.35;
    } else {
      this.splash(ship.x - ship.size * 0.8, ship.y, 1.1);
      if (shot.kind === "waves") this.splash(ship.x + ship.size * 0.9, ship.y, 1.1);
      this.spin += shot.kind === "waves" ? 0.4 : 0.85;
    }
  }

  private track(shot: Shot, ship: Ship): void {
    const k = Math.min(1, shot.age / FLIGHT[shot.kind]);
    const [tx, ty] = [ship.x + shot.aim[0] * ship.size, ship.y - shot.aim[1] * ship.size];
    const [fx, fy] = shot.from;
    if (shot.kind === "ball" && k < 1) {
      const [x, y] = [fx + (tx - fx) * k, fy + (ty - fy) * k - Math.sin(Math.PI * k) * ship.size * 0.55];
      this.add({ x, y, size: 17, life: 0.05, color: IRON });
      this.add({ x, y, size: 11, grow: 14, life: 0.4, color: FOAM });
    } else if (shot.kind === "torpedo" && k < 1) {
      const deep = ship.y + ship.size * 0.42;
      const [x, y] = [fx + (tx - fx) * k, deep + (ty - deep) * k * k];
      this.add({ x, y, size: 15, life: 0.05, color: HOT });
      this.add({ x: x - 8, y: y + spread(5), vy: -26, size: 3 + Math.random() * 6, life: 0.9 });
    } else if (shot.kind === "lightning" && k >= 1 && !shot.hit) {
      this.bolt = [ship.x + ship.size * 0.02, ship.y - ship.size * 1.44, Math.random()];
      this.flash = 1;
    }
    if (k < 1 || shot.hit) return;
    if (shot.kind === "lightning") this.land(shot, this.bolt[0], this.bolt[1], ship);
    else this.land(shot, tx, ty, ship);
  }

  /** Waves on their way across, as bumps in the sea. */
  surges(ship: Ship): [Surge, Surge] {
    const flat: Surge = [0, 0, 1];
    const at = (shot: Shot, from: number): Surge => {
      const k = shot.age / FLIGHT[shot.kind];
      const rise = Math.min(1, k * 2) * Math.max(0, 1 - Math.max(0, k - 0.9) / 0.9);
      const tall = shot.kind === "breaker" ? 0.62 : 0.36;
      return [ship.x + from * ship.size * 2.8 * (1 - k), ship.size * tall * rise, ship.size * 0.62];
    };
    const wave = this.shots.filter((s) => s.kind === "waves" || s.kind === "breaker").at(-1);
    if (!wave) return [flat, flat];
    return [at(wave, -1), wave.kind === "waves" ? at(wave, 1) : flat];
  }

  step(dt: number, ship: Ship, sea: Pick<Frame, "mood" | "surges" | "time">): void {
    for (const shot of this.shots) {
      shot.age += dt;
      this.track(shot, ship);
    }
    this.shots = this.shots.filter((s) => s.age < FLIGHT[s.kind] * 1.9);
    this.flash *= Math.exp(-dt * 5.5);
    this.spin += (-this.heel * 26 - this.spin * 2.1) * dt;
    this.heel += this.spin * dt;
    for (const d of this.dots) {
      d.age += dt;
      d.vy += d.fall * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      // The spent ball drops into the sea.
      if (d.color === IRON && d.life > 1 && d.vy > 0 && d.y > ship.y + surface(sea, d.x)) {
        d.life = 0;
        this.splash(d.x, d.y, 0.6);
      }
    }
    for (let i = this.dots.length - 1; i >= 0; i--) {
      const d = this.dots[i];
      if (d && d.age >= d.life) this.dots.splice(i, 1);
    }
  }

  list(): number[] {
    return this.dots.flatMap((d) => {
      const k = d.age / d.life;
      const size = d.size + d.grow * (1 - (1 - k) ** 2);
      return [d.x, d.y, Math.min(size, 400), d.color === IRON ? 1 : 1 - k * k, ...d.color, Number(d.ring)];
    });
  }
}

// Draws the sea and the ships with WebGL 2. No library, and nothing to download.
import { frameMesh, hullMesh, type Mesh, rigMesh, SAIL_CENTRES, SAIL_COUNT, sailMesh, type Vec } from "./model";
import type { Mood } from "./moods";
import {
  DOT_FRAG, DOT_VERT, LINE_FRAG, LINE_VERT, SCREEN_VERT, SEA_FRAG, SHIP_FRAG, SHIP_VERT, SKY_FRAG, WEATHER_FRAG,
} from "./shaders";

export interface Ship {
  /** Where the middle of the ship meets the water, in CSS pixels. */
  x: number;
  y: number;
  /** Pixels for one model unit. The hull is about two units long. */
  size: number;
  yaw: number;
  roll: number;
  pitch: number;
}
/** Another ship, further off. `haze` fades it toward the sky. */
export interface Consort extends Ship {
  haze: number;
}
/** A wave crossing the sea: where it is, how high, and how wide. */
export type Surge = [x: number, height: number, width: number];

export interface Frame {
  mood: Mood;
  ship: Ship;
  consorts: Consort[];
  sun: [x: number, y: number, radius: number];
  /** How far each of the 16 sails is set, and how much it glows in the signal colour. */
  set: readonly number[];
  signals: readonly number[];
  surges: [Surge, Surge];
  flash: number;
  bolt: [x: number, y: number, seed: number];
  /** x, y, size, alpha, red, green, blue, ring. */
  dots: number[];
  /** How far below the surface the wave lines are drawn. */
  reach: number;
  time: number;
}

/** The height of the water at x. This is `swell` in shaders.ts for row 0. */
export function surface(f: Pick<Frame, "mood" | "surges" | "time">, x: number): number {
  const [swell, storm, t] = [f.mood.swell[0] ?? 0, f.mood.storm[0] ?? 0, f.time];
  const calm = Math.sin(x * 0.011 + t * 0.7) * 4 + Math.sin(x * 0.023 - t * 0.5) * 2.2;
  const rough = Math.sin(x * 0.0052 - t * 1.25) * 20 + Math.sin(x * 0.013 + t * 1.7) * 7;
  const lift = f.surges.reduce((sum, [at, height, width]) => sum + height * Math.exp(-(((x - at) / width) ** 2)), 0);
  return calm * swell + rough * storm - lift;
}

/** Where a point on the ship lands on the page. */
export function place(ship: Ship, [x, y, z]: Vec): [number, number] {
  const [cr, sr] = [Math.cos(ship.roll), Math.sin(ship.roll)];
  const [cy, sy] = [Math.cos(ship.yaw), Math.sin(ship.yaw)];
  const [cp, sp] = [Math.cos(ship.pitch), Math.sin(ship.pitch)];
  const [y1, z1] = [y * cr - z * sr, y * sr + z * cr];
  const [x2, z2] = [x * cy + z1 * sy, -x * sy + z1 * cy];
  const f = (5.2 / (5.2 + y1 * sp + z2 * cp)) * ship.size;
  return [ship.x + x2 * f, ship.y - (y1 * cp - z2 * sp) * f];
}
export const sailAt = (ship: Ship, i: number): [number, number] => place(ship, SAIL_CENTRES[i] ?? [0, 0, 0]);

const SHADOW = 1024;

class Program {
  readonly id: WebGLProgram;
  private readonly places = new Map<string, WebGLUniformLocation | null>();
  constructor(private readonly gl: WebGL2RenderingContext, vert: string, frag: string) {
    this.id = gl.createProgram();
    for (const [kind, source] of [[gl.VERTEX_SHADER, vert], [gl.FRAGMENT_SHADER, frag]] as const) {
      const shader = gl.createShader(kind);
      if (!shader) continue;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(this.id, shader);
    }
    gl.linkProgram(this.id);
  }
  /** Asked for only once every program has been sent off, so the browser can compile them side by side. */
  check(): void {
    const { gl } = this;
    if (gl.getProgramParameter(this.id, gl.LINK_STATUS)) return;
    const logs = (gl.getAttachedShaders(this.id) ?? []).map((s) => gl.getShaderInfoLog(s));
    throw new Error(`sea: ${gl.getProgramInfoLog(this.id)} ${logs.join(" ")}`);
  }
  set(name: string, value: number | boolean | readonly number[]): void {
    const { gl } = this;
    if (!this.places.has(name)) this.places.set(name, gl.getUniformLocation(this.id, name));
    const at = this.places.get(name) ?? null;
    if (!at) return;
    if (typeof value === "boolean") gl.uniform1i(at, Number(value));
    else if (typeof value === "number") gl.uniform1f(at, value);
    else if (value.length === 2) gl.uniform2fv(at, value);
    else if (value.length === 3) gl.uniform3fv(at, value);
    else gl.uniform1fv(at, value);
  }
  use(values: Record<string, number | boolean | readonly number[]>): void {
    this.gl.useProgram(this.id);
    for (const [name, value] of Object.entries(values)) this.set(name, value);
  }
}

interface Shape {
  vao: WebGLVertexArrayObject;
  buffer: WebGLBuffer;
  count: number;
}

export class Sea {
  private readonly gl: WebGL2RenderingContext;
  private readonly programs: Record<"sky" | "sea" | "ship" | "line" | "dot" | "weather", Program>;
  private readonly shapes = {} as Record<"hull" | "sails" | "full" | "rig" | "frames", Shape>;
  /** Set-up left to do, one piece for each frame, so the page never stalls while the ship is built. */
  private readonly chores: (() => void)[];
  private readonly dots: Shape;
  private readonly blank: WebGLVertexArrayObject;
  private readonly shadow: { target: WebGLFramebuffer; texture: WebGLTexture };
  /** No graphics card: each frame is slow, so the caller should draw only when something changes. */
  readonly software: boolean;
  private lastSet = "";
  private checked = false;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const want: WebGLContextAttributes = { alpha: false, antialias: true, powerPreference: "low-power" };
    const gl = canvas.getContext("webgl2", want) as WebGL2RenderingContext | null;
    if (!gl) throw new Error("sea: no WebGL 2");
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const card = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    this.software = /swiftshader|llvmpipe|software|basic render/i.test(card);
    this.gl = gl;
    this.programs = {
      sky: new Program(gl, SCREEN_VERT, SKY_FRAG),
      sea: new Program(gl, SCREEN_VERT, SEA_FRAG),
      ship: new Program(gl, SHIP_VERT, SHIP_FRAG),
      line: new Program(gl, LINE_VERT, LINE_FRAG),
      dot: new Program(gl, DOT_VERT, DOT_FRAG),
      weather: new Program(gl, SCREEN_VERT, WEATHER_FRAG),
    };
    const body = [3, 3, 3];
    const full = Array.from({ length: SAIL_COUNT }, () => 1);
    this.chores = [
      () => {
        this.shapes.hull = this.shape(hullMesh(), body);
      },
      () => {
        const sails = sailMesh(full);
        this.shapes.sails = this.shape(sails, body);
        this.shapes.full = this.shape(sails, body);
      },
      () => {
        this.shapes.rig = this.shape(rigMesh(), body);
        this.shapes.frames = this.shape(frameMesh(), body);
      },
    ];
    this.dots = this.shape({ data: new Float32Array(8), index: new Uint16Array(1) }, [4, 4]);
    this.blank = gl.createVertexArray();
    this.shadow = this.shadowMap();
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  /** True once the shaders are ready. Asking earlier would stall the page while they compile. */
  ready(): boolean {
    if (this.checked) return true;
    const chore = this.chores.shift();
    if (chore) {
      chore();
      return false;
    }
    const { gl } = this;
    const parallel = gl.getExtension("KHR_parallel_shader_compile");
    const all = Object.values(this.programs);
    if (parallel && !all.every((p) => gl.getProgramParameter(p.id, parallel.COMPLETION_STATUS_KHR))) return false;
    for (const p of all) p.check();
    this.checked = true;
    return true;
  }

  private shape(mesh: Mesh, sizes: number[]): Shape {
    const { gl } = this;
    const [vao, buffer] = [gl.createVertexArray(), gl.createBuffer()];
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.data, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.index, gl.STATIC_DRAW);
    const stride = sizes.reduce((a, b) => a + b, 0) * 4;
    let offset = 0;
    sizes.forEach((size, i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, size, gl.FLOAT, false, stride, offset);
      offset += size * 4;
    });
    gl.bindVertexArray(null);
    return { vao, buffer, count: mesh.index.length };
  }

  private shadowMap(): { target: WebGLFramebuffer; texture: WebGLTexture } {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SHADOW, SHADOW);
    for (const [key, value] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL],
    ] as const) gl.texParameteri(gl.TEXTURE_2D, key, value);
    const target = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
    gl.drawBuffers([gl.NONE]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { target, texture };
  }

  private draw(shape: Shape): void {
    this.gl.bindVertexArray(shape.vao);
    this.gl.drawElements(this.gl.TRIANGLES, shape.count, this.gl.UNSIGNED_SHORT, 0);
  }
  private screen(): void {
    this.gl.bindVertexArray(this.blank);
    this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
  }

  private setSails(set: readonly number[]): void {
    const key = set.map((n) => n.toFixed(3)).join();
    if (key === this.lastSet) return;
    this.lastSet = key;
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.shapes.sails.buffer);
    this.gl.bufferData(this.gl.ARRAY_BUFFER, sailMesh(set).data, this.gl.DYNAMIC_DRAW);
  }

  private drawShip(f: Frame, ship: Ship, view: number[], haze: number, lead: boolean): void {
    const { gl, programs, shapes } = this;
    const m = f.mood;
    const turn = {
      uView: view,
      uPlace: [ship.x, ship.y, ship.size],
      uCos: [Math.cos(ship.roll), Math.cos(ship.yaw), Math.cos(ship.pitch)],
      uSin: [Math.sin(ship.roll), Math.sin(ship.yaw), Math.sin(ship.pitch)],
      uTime: f.time,
      uWind: 1 + (m.storm[0] ?? 0) * 1.5,
    };
    const sails = lead ? shapes.sails : shapes.full;
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    programs.ship.use({ ...turn, uCasting: true });
    if (lead) {
      // A texture can't be read while it is drawn to, even by a shader that never gets that far.
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadow.target);
      gl.viewport(0, 0, SHADOW, SHADOW);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      this.draw(sails);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, this.shadow.texture);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    }
    gl.clear(gl.DEPTH_BUFFER_BIT);
    programs.ship.use({
      uCasting: false, uShadowOn: Number(lead), uHaze: haze, uFade: m.bottom, uFlash: f.flash,
      uSail: m.sail, uSailShade: m.sailShade, uSignal: m.signal, uSignalShade: m.signalShade,
      uHullColor: m.hull, uHullShade: m.hullShade,
    });
    gl.uniform1fv(gl.getUniformLocation(programs.ship.id, "uSignals"), lead ? f.signals : f.signals.map(() => 0));
    this.draw(sails);
    this.draw(shapes.hull);
    gl.enable(gl.BLEND);
    const ink = m.rig.map((n, i) => n + ((m.bottom[i] ?? n) - n) * haze);
    programs.line.use({ ...turn, uInk: ink, uMin: 1, uBelow: 0 });
    this.draw(shapes.rig);
    gl.disable(gl.DEPTH_TEST);
  }

  private drawWater(f: Frame, y: number, row: number, tint: { color: number[]; deep: number[]; lines: number }, ship?: Ship): void {
    const m = f.mood;
    this.programs.sea.use({
      uY: y, uRow: row, uColor: tint.color, uDeep: tint.deep, uCrest: m.crest, uFoam: m.foam, uDisc: m.disc,
      uLines: tint.lines, uReach: f.reach, uGlint: m.glint, uSun: f.sun,
      uHull: ship ? [ship.x, ship.size * Math.abs(Math.cos(ship.yaw)) * 1.05, 1] : [0, 1, 0],
    });
    this.screen();
  }

  render(f: Frame, width: number, height: number, dpr: number): void {
    const { gl, canvas, programs } = this;
    const [w, h] = [Math.round(width * dpr), Math.round(height * dpr)];
    if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
    this.setSails(f.set);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    const m = f.mood;
    const view = [width, height];
    const common = { uView: view, uDpr: h / height, uTime: f.time };
    const water = { ...common, uSwell: m.swell, uStorm: m.storm, uSurgeA: f.surges[0], uSurgeB: f.surges[1] };
    programs.sky.use({
      ...common, uHorizon: f.ship.y, uTop: m.top, uBottom: m.bottom, uDisc: m.disc, uSun: f.sun,
      uCloudColor: m.cloud, uStars: m.stars, uCloud: m.clouds, uFlash: f.flash,
    });
    this.screen();
    gl.enable(gl.BLEND);
    programs.sea.use(water);
    programs.line.use(water);

    const base = f.ship.y;
    const band = Math.min(44, height * 0.045);
    const far = [...f.consorts].sort((a, b) => a.y - b.y);
    for (const c of far) {
      this.drawShip(f, c, view, c.haze, false);
      const color = m.far.map((n, i) => n + ((m.mid[i] ?? n) - n) * (1 - c.haze));
      this.drawWater(f, c.y, 2 + c.haze * 9, { color, deep: color, lines: 0 }, c);
    }
    if (!far.length) this.drawWater(f, base - band, 5, { color: m.far, deep: m.far, lines: 0 });
    this.drawWater(f, base - band * 0.45, 3, { color: m.mid, deep: m.mid, lines: 0 });
    this.drawShip(f, f.ship, view, 0, true);
    this.drawWater(f, base, 0, { color: m.sea, deep: m.deep, lines: 1 }, f.ship);
    programs.line.use({ uInk: m.xray, uBelow: 1, uY: base, uDpr: common.uDpr, uView: view });
    this.draw(this.shapes.frames);
    this.drawDots(f, common);
    if ((m.rain[0] ?? 0) > 0.01 || f.flash > 0.01) {
      programs.weather.use({ ...common, uRain: m.rain, uFlash: f.flash, uBolt: f.bolt });
      this.screen();
    }
  }

  private drawDots(f: Frame, common: Record<string, number | number[]>): void {
    if (!f.dots.length) return;
    const { gl } = this;
    this.programs.dot.use(common);
    gl.bindVertexArray(this.dots.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dots.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(f.dots), gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.POINTS, 0, f.dots.length / 8);
  }
}

import { drawShip, SAIL_COUNT, type Look, type Scene, type View } from "./ship";

const calm = matchMedia("(prefers-reduced-motion: reduce)");
const clamp = (n: number, lo = 0, hi = 1): number => Math.min(hi, Math.max(lo, n));

const DAY: Look = {
  sail: [255, 255, 255],
  sailShadow: [255, 186, 148],
  signal: [255, 176, 92],
  signalShadow: [220, 90, 40],
  hull: [13, 33, 29],
  rig: "#0d211d",
  sea: "#06231f",
  crest: "#2c6b5e",
  xray: "#ff7a50",
  disc: "#ffa766",
};
const NIGHT: Look = {
  sail: [240, 247, 243],
  sailShadow: [118, 168, 156],
  signal: [255, 104, 58],
  signalShadow: [168, 46, 14],
  hull: [255, 84, 38],
  rig: "#8fb5a9",
  sea: "#031613",
  crest: "#1d5247",
  xray: "#3f8a7a",
  disc: "#0d3a34",
};

interface Stage {
  look: Look;
  view: (w: number, h: number, time: number) => View;
  update?: (dt: number) => void;
  set: number[];
  signal: boolean[];
}

/** Runs a canvas only while it is on screen, and draws single frames when motion is reduced. */
function mount(canvas: HTMLCanvasElement, stage: Stage): () => void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};
  let frame = 0;
  let last = 0;
  let onScreen = false;

  const render = (now: number): void => {
    const [w, h] = [canvas.clientWidth, canvas.clientHeight];
    const dpr = Math.min(devicePixelRatio || 1, w > 900 ? 2 : 1.5);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    stage.update?.(calm.matches ? 1 : Math.min(0.1, (now - last) / 1000));
    last = now;
    const time = calm.matches ? 0 : now / 1000;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const scene: Scene = { ...stage, view: stage.view(w, h, time), time };
    drawShip(ctx, scene, w, h);
  };
  // Slow swell needs few frames. Draw at 30 a second, and fewer when drawing itself is slow.
  let cost = 0;
  const loop = (now: number): void => {
    if (now - last >= Math.max(31, cost * 4) || calm.matches) {
      const start = performance.now();
      render(now);
      cost += (performance.now() - start - cost) * 0.2;
    }
    frame = onScreen && !calm.matches ? requestAnimationFrame(loop) : 0;
  };
  const wake = (): void => {
    if (onScreen && !frame) frame = requestAnimationFrame(loop);
  };
  new IntersectionObserver(([entry]) => {
    onScreen = entry?.isIntersecting ?? false;
    wake();
  }).observe(canvas);
  new ResizeObserver(wake).observe(canvas);
  addEventListener("scroll", wake, { passive: true });
  calm.addEventListener("change", wake);
  return wake;
}

const allSet = (): number[] => Array.from({ length: SAIL_COUNT }, () => 1);
const noSignal = (): boolean[] => Array.from({ length: SAIL_COUNT }, () => false);

const hull = (time: number): { roll: number; bob: number } => ({
  roll: Math.sin(time * 0.6) * 0.025,
  bob: Math.sin(time * 0.8) * 3,
});

function hero(): void {
  const canvas = document.querySelector<HTMLCanvasElement>("#hero-ship");
  const area = canvas?.closest("section");
  if (!canvas || !area) return;
  let turn = 0;
  let target = 0;
  let dragFrom: number | null = null;
  const stage: Stage = {
    look: DAY,
    set: allSet(),
    signal: noSignal(),
    update: (dt) => {
      turn += (target - turn) * Math.min(1, dt * 4);
    },
    view: (w, h, time) => {
      const wide = w > 900;
      const { roll, bob } = hull(time);
      return {
        cx: wide ? w * 0.685 : w * 0.46,
        cy: h * (wide ? 0.8 : 0.84) + bob,
        size: wide ? Math.min(w * 0.215, h * 0.47) : Math.min(w * 0.33, h * 0.25),
        yaw: 0.62 + turn,
        pitch: -0.05,
        roll: roll + 0.03,
      };
    },
  };
  const wake = mount(canvas, stage);
  let base = 0;
  canvas.addEventListener("pointerdown", (e) => {
    dragFrom = e.clientX;
    base = target;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (dragFrom === null) return;
    target = base + (e.clientX - dragFrom) * 0.008;
    wake();
  });
  const release = (): void => {
    dragFrom = null;
  };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
}

function voyage(): void {
  const canvas = document.querySelector<HTMLCanvasElement>("#voyage-ship");
  const steps = [...document.querySelectorAll<HTMLElement>("[data-stages]")];
  const picker = document.querySelector<HTMLElement>("#picker");
  if (!canvas || !picker) return;
  const order = (canvas.dataset.order ?? "").split(",");
  const inputs = [...picker.querySelectorAll<HTMLInputElement>("input[type=radio]")];
  const result = picker.querySelector<HTMLElement>("#picker-result");
  let progress = 0;

  const chosen = (): { runs: Set<string>; waits: Set<string> } => {
    const input = inputs.find((i) => i.checked);
    const split = (s?: string): Set<string> => new Set((s ?? "").split(",").filter(Boolean));
    return { runs: split(input?.dataset.runs), waits: split(input?.dataset.waits) };
  };
  const describe = (): void => {
    const input = inputs.find((i) => i.checked);
    if (!input || !result) return;
    result.textContent = input.dataset.summary ?? "";
    const { runs, waits } = chosen();
    for (const chip of picker.querySelectorAll<HTMLElement>("[data-stage]")) {
      const id = chip.dataset.stage ?? "";
      chip.dataset.state = waits.has(id) ? "waits" : runs.has(id) ? "runs" : "off";
    }
  };

  const stage: Stage = {
    look: NIGHT,
    set: Array.from({ length: SAIL_COUNT }, () => 0),
    signal: noSignal(),
    update: (dt) => {
      // The reading line sits a little below the middle, where a step's heading is read.
      const line = innerHeight * 0.68;
      const picking = picker.getBoundingClientRect().top < line;
      const active = steps.filter((s) => s.getBoundingClientRect().top < line);
      const reached = new Set(active.flatMap((s) => (s.dataset.stages ?? "").split(",")));
      const now = new Set((active.at(-1)?.dataset.stages ?? "").split(","));
      const { runs, waits } = chosen();
      order.forEach((id, i) => {
        const goal = (picking ? runs : reached).has(id) ? 1 : 0;
        stage.signal[i] = picking ? waits.has(id) : now.has(id);
        const from = stage.set[i] ?? 0;
        stage.set[i] = from + (goal - from) * Math.min(1, dt * (2.6 + (i % 3) * 0.7));
      });
      progress += ((picking ? 1 : active.length / (steps.length + 1)) - progress) * Math.min(1, dt * 2);
      for (const s of steps) s.toggleAttribute("data-active", s === active.at(-1) && !picking);
    },
    view: (w, h, time) => {
      const wide = w > 900;
      const { roll, bob } = hull(time);
      return {
        cx: wide ? w * 0.7 : w * 0.5,
        cy: h * (wide ? 0.78 : 0.8) + bob,
        size: wide ? Math.min(w * 0.2, h * 0.43) : Math.min(w * 0.3, h * 0.46),
        yaw: -0.35 + progress * 1.15,
        pitch: -0.05,
        roll,
      };
    },
  };
  const wake = mount(canvas, stage);
  for (const input of inputs) {
    input.addEventListener("change", () => {
      describe();
      wake();
    });
  }
  describe();
}

function farewell(): void {
  const canvas = document.querySelector<HTMLCanvasElement>("#last-ship");
  if (!canvas) return;
  mount(canvas, {
    look: DAY,
    set: allSet(),
    signal: noSignal(),
    view: (w, h, time) => {
      const box = canvas.getBoundingClientRect();
      const seen = clamp((innerHeight - box.top) / (box.height + innerHeight * 0.2));
      const { roll, bob } = hull(time);
      return {
        cx: w * (0.18 + 0.52 * seen),
        cy: h * 0.8 + bob,
        size: Math.min(w * 0.2, h * 0.34),
        yaw: 0.5,
        pitch: -0.05,
        roll: roll + 0.03,
      };
    },
  });
}

function attacks(): void {
  const tabs = [...document.querySelectorAll<HTMLButtonElement>("[role=tab]")];
  const show = (tab: HTMLButtonElement, focus = false): void => {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      const panel = document.getElementById(t.getAttribute("aria-controls") ?? "");
      if (panel) panel.hidden = !on;
    }
    if (focus) tab.focus();
  };
  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => show(tab));
    tab.addEventListener("keydown", (e) => {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      const next = step ? tabs[(i + step + tabs.length) % tabs.length] : undefined;
      if (!next) return;
      e.preventDefault();
      show(next, true);
    });
  });
  if (tabs[0]) show(tabs[0]);
}

function copyButtons(): void {
  const status = document.querySelector("#copy-status");
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
    button.addEventListener("click", async () => {
      const label = button.querySelector("[data-label]") ?? button;
      const before = label.textContent;
      let message = "Copied";
      try {
        await navigator.clipboard.writeText(button.dataset.copy ?? "");
      } catch {
        message = "Press Ctrl+C";
        const code = button.parentElement?.querySelector("code");
        if (code) getSelection()?.selectAllChildren(code);
      }
      label.textContent = message;
      if (status) status.textContent = message;
      setTimeout(() => {
        label.textContent = before;
        if (status) status.textContent = "";
      }, 1600);
    });
  }
}

hero();
voyage();
farewell();
attacks();
copyButtons();

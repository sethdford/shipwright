import { ATTACKS } from "./attacks";
import { type Rigging, Voyage } from "./voyage";
import { wheel } from "./wheel";

const words = (s?: string): string[] => (s ?? "").split(",").filter(Boolean);

/** Reads the page to decide which sails should be up. Returns the rule the ship follows. */
function stages(ship: () => Voyage | undefined): Rigging {
  const order = words(document.querySelector<HTMLElement>("#stages")?.dataset.order);
  const steps = [...document.querySelectorAll<HTMLElement>("[data-stages]")];
  const picker = document.querySelector<HTMLElement>("#picker");
  const inputs = [...document.querySelectorAll<HTMLInputElement>("#picker input[type=radio]")];
  const result = document.querySelector<HTMLElement>("#picker-result");
  const texts = [...document.querySelectorAll<HTMLElement>(".log .step")];
  let progress = 0;

  const chosen = (): { runs: string[]; waits: string[] } => {
    const input = inputs.find((i) => i.checked);
    return { runs: words(input?.dataset.runs), waits: words(input?.dataset.waits) };
  };
  const describe = (): void => {
    const input = inputs.find((i) => i.checked);
    if (!input || !result) return;
    result.textContent = input.dataset.summary ?? "";
    const { runs, waits } = chosen();
    for (const chip of document.querySelectorAll<HTMLElement>("#picker [data-stage]")) {
      const id = chip.dataset.stage ?? "";
      chip.dataset.state = waits.includes(id) ? "waits" : runs.includes(id) ? "runs" : "off";
    }
  };
  for (const input of inputs) {
    input.addEventListener("change", () => {
      describe();
      ship()?.wake();
    });
  }
  describe();

  return () => {
    // The reading line sits a little below the middle, where a step's heading is read.
    const line = innerHeight * 0.68;
    const picking = (picker?.getBoundingClientRect().top ?? 0) < line;
    const active = steps.filter((s) => s.getBoundingClientRect().top < line);
    const current = picking ? undefined : active.at(-1);
    for (const s of steps) s.toggleAttribute("data-active", s === current);
    // On a phone the words rise past the ship, so they fade before they reach it.
    for (const text of texts) {
      const top = text.firstElementChild?.getBoundingClientRect().top ?? 0;
      const seen = innerWidth > 900 ? 1 : Math.min(1, Math.max(0, (top / innerHeight - (text === picker ? 0.2 : 0.3)) / 0.14));
      text.style.opacity = seen === 1 ? "" : seen.toFixed(2);
    }
    const now = words(current?.dataset.stages);
    const { runs, waits } = chosen();
    const up = picking ? runs : active.flatMap((s) => words(s.dataset.stages));
    const glow = picking ? waits : now;
    const goal = picking ? 1 : active.length / (steps.length + 1);
    progress = ship()?.quiet ? goal : progress + (goal - progress) * 0.035;
    return {
      up: (i) => up.includes(order[i] ?? ""),
      glow: (i) => glow.includes(order[i] ?? ""),
      labels: now.map((id) => order.indexOf(id)),
      progress,
    };
  };
}

/** Drag the ship in the first screen to turn it. */
function dragging(voyage: Voyage): void {
  const hero = document.querySelector<HTMLElement>(".hero");
  let from: number | null = null;
  hero?.addEventListener("pointerdown", (e) => {
    if (e.target !== hero) return;
    from = e.clientX;
    hero.setPointerCapture(e.pointerId);
  });
  hero?.addEventListener("pointermove", (e) => {
    if (from === null) return;
    voyage.turnBy((e.clientX - from) * 0.008);
    from = e.clientX;
  });
  for (const end of ["pointerup", "pointercancel"]) {
    hero?.addEventListener(end, () => {
      from = null;
    });
  }
}

/** The four attacks: each tab fires at the ship, and the answer prints once it lands. */
function attacks(voyage?: Voyage): void {
  const section = document.querySelector<HTMLElement>("#sink");
  const tabs = [...document.querySelectorAll<HTMLButtonElement>("[role=tab]")];
  const tally = document.querySelector<HTMLElement>("#tally");
  let shots = 0;
  const count = (): void => {
    shots++;
    if (tally) tally.textContent = `${shots} ${shots === 1 ? "shot" : "shots"} fired. Still afloat.`;
  };
  const fire = (i: number, panel: HTMLElement): void => {
    const wait = voyage?.fire(ATTACKS[i] ?? "ball") ?? 0;
    panel.style.setProperty("--lands", `${wait}s`);
    panel.classList.remove("fired");
    void panel.offsetWidth;
    panel.classList.add("fired");
    count();
  };
  const show = (tab: HTMLButtonElement, shoot = true): void => {
    tabs.forEach((t, i) => {
      const on = t === tab;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      const panel = document.getElementById(t.getAttribute("aria-controls") ?? "");
      if (!panel) return;
      panel.hidden = !on;
      if (on && shoot) fire(i, panel);
    });
  };
  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => show(tab));
    tab.addEventListener("keydown", (e) => {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      const next = step ? tabs[(i + step + tabs.length) % tabs.length] : undefined;
      if (!next) return;
      e.preventDefault();
      show(next);
      next.focus();
    });
  });
  if (tabs[0]) show(tabs[0], false);
  if (!voyage) return;
  // The first shot goes off by itself, once the ship is in view.
  const sight = section?.querySelector("[data-waterline]");
  const watch = new IntersectionObserver(([entry]) => {
    if (!entry?.isIntersecting || !tabs[0]) return;
    watch.disconnect();
    if (shots === 0) show(tabs[0]);
  }, { threshold: 0.7 });
  if (sight) watch.observe(sight);
  // Click the storm and you fire from there.
  section?.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest("button, a, [role=tabpanel], h2, p")) return;
    voyage.fire("ball", [e.clientX, e.clientY]);
    count();
  });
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

/** A way to the install steps from anywhere, except where one is already on screen. */
function hail(): void {
  const link = document.querySelector<HTMLElement>(".hail");
  const spots = document.querySelectorAll(".hero, #sink, #start, .last");
  const seen = new Set<Element>();
  const watch = new IntersectionObserver((entries) => {
    for (const e of entries) e.isIntersecting ? seen.add(e.target) : seen.delete(e.target);
    link?.toggleAttribute("data-on", seen.size === 0);
  });
  for (const spot of spots) watch.observe(spot);
}

function launch(): Voyage | undefined {
  const canvas = document.querySelector<HTMLCanvasElement>("#sea");
  if (!canvas) return undefined;
  let voyage: Voyage | undefined;
  const rigging = stages(() => voyage);
  try {
    voyage = new Voyage(canvas, rigging);
  } catch {
    // Without WebGL 2 the page keeps its colours and a still picture of the ship.
    document.documentElement.classList.add("still");
  }
  return voyage;
}

const voyage = launch();
if (voyage) dragging(voyage);
attacks(voyage);
wheel();
copyButtons();
hail();

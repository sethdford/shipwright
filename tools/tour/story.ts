/** Different commands about the same runs must agree. Each line reads one number from one view. */
import type { TourWorld } from "./world";

type Fact = "runs" | "running" | "waiting" | "shipped" | "failed" | "spent";

/** What happened in this world, see `FOUR_RUNS`. */
export const STORY: Readonly<Record<Fact, number>> = {
  runs: 4,
  running: 1,
  waiting: 1,
  shipped: 1,
  failed: 1,
  spent: 0.15,
};

const VIEWS: Readonly<Record<string, Partial<Record<Fact, RegExp>>>> = {
  "mission-control show": {
    running: /Active: (\d+)/,
    waiting: /Waiting for you: (\d+)/,
    shipped: /Completed: (\d+)/,
    failed: /Failed: (\d+)/,
  },
  "otel metrics": {
    runs: /^shipwright_pipelines_total (\d+)/m,
    running: /^shipwright_active_pipelines (\d+)/m,
    waiting: /^shipwright_waiting_pipelines (\d+)/m,
  },
  "otel report": {
    runs: /Pipelines total: +(\d+)/,
    running: /Active pipelines: +(\d+)/,
    waiting: /Waiting for you: +(\d+)/,
    shipped: /Completed \/ Failed: +(\d+)/,
    failed: /Completed \/ Failed: +\d+ \/ (\d+)/,
    spent: /Total cost \(USD\): +\$([\d.]+)/,
  },
  "daemon status": { running: /Active Jobs \((\d+)/ },
  "daemon metrics": {
    runs: /Issues processed +(\d+)/,
    shipped: /\((\d+) passed/,
    failed: /(\d+) failed\)/,
  },
  "fleet metrics": { shipped: /TOTAL +\d+ +(\d+)/, failed: /TOTAL +\d+ +\d+ +(\d+)/ },
  "retro summary": { shipped: /"succeeded":(\d+)/, failed: /"failed":(\d+)/ },
  "optimize report": { shipped: /\((\d+) succeeded/ },
  "activity stats": { runs: /Pipelines: (\d+)/ },
  roi: { shipped: /(\d+) merged/, spent: /\$([\d.]+) spend/ },
  "cost show": { spent: /Total spend: +\$([\d.]+)/ },
  "budget status": { spent: /\$([\d.]+) spent today/ },
};

const LISTS = ["trace list", "replay list"];
const STATES: Partial<Record<Fact, string>> = {
  running: "running",
  waiting: "waiting",
  shipped: "success",
  failed: "failure",
};

const tell = (view: string, fact: string, said: string | number, want: number): string =>
  `${view} says ${fact} = ${said}, but it is ${want}`;

function askList(view: string, text: string): string[] {
  const rows = text.split("\n").filter((line) => /^\s*#\d+ /.test(line));
  return Object.entries(STATES).flatMap(([fact, state]) => {
    const said = rows.filter((row) => row.includes(` ${state} `)).length;
    const want = STORY[fact as Fact];
    return said === want ? [] : [tell(view, fact, said, want)];
  });
}

/** Every view that tells the story in another way than the runs that happened. */
export async function contradictions(world: TourWorld): Promise<string[]> {
  const found: string[] = [];
  for (const [view, facts] of Object.entries(VIEWS)) {
    const { out } = await world.run(...view.split(" "));
    for (const [fact, pattern] of Object.entries(facts)) {
      const said = pattern.exec(out)?.[1];
      const want = STORY[fact as Fact];
      if (Number(said ?? Number.NaN) !== want)
        found.push(tell(view, fact, said ?? "nothing", want));
    }
  }
  for (const view of LISTS) found.push(...askList(view, (await world.run(...view.split(" "))).out));
  return found;
}

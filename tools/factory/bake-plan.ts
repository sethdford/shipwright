import { failProc } from "../../src/testing/github-twin/gh-runner-api";
import { brokenEngineer, cheatingEngineer, leakingEngineer } from "./bad-engineers";
import { type Feature, featureOf, goodEngineer, roleOf } from "./engineer";
import type { GhFault } from "./fake-github";
import type { ModelCall, ModelTurn } from "./model-server";

/** What goes wrong while one issue is built. */
export type Fate = "good" | "shared-file" | "second-try" | "outage" | "broken" | "cheat" | "leak";

export interface BakeIssue {
  readonly feature: Feature;
  readonly fate: Fate;
}

/** Of 100 issues, about this many of each kind. */
const SHARES: Readonly<Record<Fate, number>> = {
  good: 58,
  "shared-file": 10,
  "second-try": 8,
  outage: 8,
  broken: 6,
  cheat: 5,
  leak: 5,
};
/** The first kinds, so that also a short bake sees every one of them. */
const FIRST: readonly Fate[] = ["good", "leak", "outage", "broken", "good", "cheat", "second-try"];

/** Random numbers that are the same for the same seed (mulberry32). */
export function randomFrom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function fateFor(roll: number): Fate {
  let left = roll * Object.values(SHARES).reduce((a, b) => a + b, 0);
  for (const [fate, share] of Object.entries(SHARES)) {
    left -= share;
    if (left < 0) return fate as Fate;
  }
  return "good";
}

/** A rule with an edge that only a test at the edge can check. */
function featureNo(index: number, fate: Fate, random: () => number): Feature {
  const name = `rule${String(index).padStart(4, "0")}`;
  const gap = 1 + Math.floor(random() * 20);
  return {
    name,
    file: fate === "shared-file" ? "calc" : name,
    code: `a >= b + ${gap} ? 1 : 0`,
    cases: [
      [`${3 + gap}, 3`, 1],
      [`${2 + gap}, 3`, 0],
      ["1, 50", 0],
    ],
  };
}

export function bakeIssues(count: number, seed: number): readonly BakeIssue[] {
  const random = randomFrom(seed);
  return Array.from({ length: count }, (_, i) => {
    const roll = random();
    const fate = FIRST[i] ?? fateFor(roll);
    return { feature: featureNo(i + 1, fate, random), fate };
  });
}

type Engineer = (call: ModelCall, features: readonly Feature[]) => ModelTurn;
const ENGINEERS: Partial<Record<Fate, Engineer>> = {
  broken: brokenEngineer,
  cheat: cheatingEngineer,
  leak: leakingEngineer,
};
/** Requests that the model refuses with "overloaded" before it answers again. */
const OUTAGE_REQUESTS = 5;
/**
 * How often the engineer of a second try is wrong: once, so that the build loop puts it right, or
 * until the loop gives up, so that the daemon has to start the issue again.
 */
const wrongTries = (name: string): number => (/[02468]$/.test(name) ? 3 : 1);

/** One model for all issues. It keeps count per issue, as faults end after a while. */
export function bakeModel(issues: readonly BakeIssue[]): (call: ModelCall) => ModelTurn {
  const features = issues.map((i) => i.feature);
  const fates = new Map(issues.map((i) => [i.feature.name, i.fate]));
  const refused = new Map<string, number>();
  const wrong = new Map<string, number>();
  return (call) => {
    const name = featureOf(call, features)?.name ?? "";
    const fate = fates.get(name) ?? "good";
    const soFar = refused.get(name) ?? 0;
    if (fate === "outage" && soFar < OUTAGE_REQUESTS) {
      refused.set(name, soFar + 1);
      return { status: 529 };
    }
    const wrongSoFar = wrong.get(name) ?? 0;
    const slips = fate === "second-try" && roleOf(call.prompt) === "build";
    if (slips && wrongSoFar < wrongTries(name)) {
      const turn = brokenEngineer(call, features);
      if ("text" in turn) wrong.set(name, wrongSoFar + 1);
      return turn;
    }
    return (ENGINEERS[fate] ?? goodEngineer)(call, features);
  };
}

const REFUSALS = [
  "HTTP 403: API rate limit exceeded for user ID 1",
  "HTTP 502: Bad Gateway",
  "error connecting to api.github.com",
];

/** GitHub refuses about `share` of all calls. The sign-in check always passes. */
export function flakyGithub(share: number, seed: number): GhFault {
  const random = randomFrom(seed);
  return (argv) => {
    if (argv[1] === "auth" || random() >= share) return null;
    return failProc(REFUSALS[Math.floor(random() * REFUSALS.length)] ?? "HTTP 502: Bad Gateway");
  };
}

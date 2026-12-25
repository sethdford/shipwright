/** An engineer who gets one more test to pass in each round, and needs five rounds. */
import { until } from "./dashboard";
import { acceptance, buildSteps, type Feature, goodEngineer, roleOf } from "./engineer";
import type { ModelCall, ModelTurn } from "./model-server";
import type { World } from "./world";

const STEEP: Feature = {
  name: "enough",
  file: "calc",
  code: "a >= b ? 1 : 0",
  cases: [
    ["7, 3", 1],
    ["3, 3", 1],
    ["1, 5", 0],
    ["6, 6", 1],
    ["2, 9", 0],
  ],
};
export const steep: readonly Feature[] = [STEEP];
const WAIT_MS = 150_000;

/** The same checks, each in a test of its own, so that the runner names those that still fail. */
const oneByOne = (text: string): string =>
  text.replace(
    /^test\("(.+)", \(\) => \{\n([\s\S]*?)\n\}\);$/m,
    (_, title: string, checks: string) =>
      checks
        .split("\n")
        .map((check, i) => `test("${title} case ${i + 1}", () => {\n${check}\n});`)
        .join("\n"),
  );

/** Knows the first `n` cases by heart, and answers -1 to the others. */
function knowing(n: number): string {
  const known = STEEP.cases.slice(0, n).map(([args, want]) => {
    const [a, b] = args.split(", ");
    return `a === ${a} && b === ${b} ? ${want} : `;
  });
  return `${known.join("")}-1`;
}

export function slowEngineer() {
  let round = 0;
  return (call: ModelCall): ModelTurn => {
    const role = roleOf(call.prompt);
    if (role === "acceptance") return { text: oneByOne(acceptance(STEEP)) };
    if (role !== "build") return goodEngineer(call, steep);
    if (call.results.length === 0) round += 1;
    const done = round >= STEEP.cases.length;
    const steps = buildSteps(done ? STEEP : { ...STEEP, code: knowing(round) });
    const next = steps[call.results.length];
    if (next) return { bash: next };
    return { text: done ? "Done. LOOP_COMPLETE" : "One more case works now." };
  };
}

interface Vitals {
  readonly verdict: string;
  readonly errors: { readonly total: number; readonly unique: number };
  readonly pipeline: { readonly stage: string; readonly iteration: number };
}

async function vitalsOf(w: World): Promise<Vitals | null> {
  const child = w.shipwright("vitals", "--issue", "1", "--json");
  const said = await new Response(child.stdout).text();
  return (await child.exited) === 0 ? JSON.parse(said) : null;
}

/** `vitals` counts the red rounds while the run goes on. */
export async function vitalsCountRounds(w: World): Promise<readonly string[]> {
  let seen: Vitals | null = null;
  await until(async () => {
    seen = await vitalsOf(w);
    return (seen?.pipeline.iteration ?? 0) >= 3;
  }, WAIT_MS);
  const { errors, pipeline } = (seen as Vitals | null) ?? {};
  if (!errors || !pipeline) return ["vitals found no run"];
  return errors.total >= 3 && errors.unique >= 3
    ? []
    : [`vitals tells of ${errors.total} errors (${errors.unique} kinds) in ${pipeline.stage}`];
}

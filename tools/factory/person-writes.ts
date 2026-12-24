/** A person who asks for more while the run is already building. */
import { buildSteps, FEATURES, goodEngineer, roleOf } from "./engineer";
import { brokenOnMain } from "./hidden-tests";
import type { ModelCall, ModelTurn } from "./model-server";
import type { World } from "./world";

const wanted = FEATURES.filter((f) => f.name === "above");
const NOTE = "Please put above(a, b) into calc.ts too: 1 when a is greater than b, otherwise 0.";

/** Builds what the issue asks, and what the person adds once somebody passes it on. */
export function listeningEngineer(call: ModelCall): ModelTurn {
  const [above] = wanted;
  if (!above || roleOf(call.prompt) !== "build" || !call.prompt.includes(NOTE)) {
    return goodEngineer(call);
  }
  const next = buildSteps(above)[call.results.length];
  return next ? { bash: next } : { text: "Added what the person asked for. LOOP_COMPLETE" };
}

export const writeToRun = (w: World) => w.shipwright("pipeline", "message", "--issue", "1", NOTE);

/** Once the run is over, main must have what the person asked for. */
export async function hasWhatWasAsked(w: World, over: () => boolean): Promise<readonly string[]> {
  while (!over()) await Bun.sleep(500);
  return brokenOnMain(w, wanted);
}

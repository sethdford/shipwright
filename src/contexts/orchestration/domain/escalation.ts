/** From weakest to strongest. A model under another name is left as it is. */
const MODELS = ["haiku", "sonnet", "opus"];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const USUAL_EFFORT = "high";
/** Nothing about the work was wrong, so more thinking changes nothing. */
const NOT_THE_WORK: ReadonlySet<string> = new Set(["environment", "transient", "timeout"]);

export interface Strength {
  readonly model: string;
  readonly effortLevel: string;
}

const oneUp = (steps: readonly string[], now: string): string | null => {
  const at = steps.indexOf(now);
  return at === -1 ? null : (steps[at + 1] ?? null);
};

/** One step up: a stronger model, and more effort once the model is the strongest. */
function stronger({ model, effortLevel }: Strength): Strength {
  const next = oneUp(MODELS, model);
  if (next) return { model: next, effortLevel };
  const effort = oneUp(EFFORTS, effortLevel || USUAL_EFFORT);
  return { model, effortLevel: effort ?? effortLevel };
}

/**
 * What the next try of an issue runs with: a step more for each try that failed at the work itself.
 * The budget of a run stays the same (ADR-0060), so a stronger try ends when that is spent.
 */
export function strengthFor(
  usual: Strength,
  failed: readonly { readonly cls: string }[],
): Strength {
  const steps = failed.filter(({ cls }) => !NOT_THE_WORK.has(cls));
  return steps.reduce<Strength>((now) => stronger(now), usual);
}

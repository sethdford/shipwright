import type { AdapterError } from "../../shared/kernel/ports";
import { ok, type Result } from "../../shared/kernel/result";
import { INCIDENT_LABEL } from "./gh-writer-helpers";

const ADDS = new Set(["--label", "--add-label"]);
const LOOK: Readonly<Record<string, readonly [color: string, text: string]>> = {
  [INCIDENT_LABEL]: ["B60205", "Shipwright circuit-breaker incident"],
  "in-progress": ["FBCA04", "Shipwright works on it"],
  "pipeline/complete": ["0E8A16", "Shipwright finished it"],
  "pipeline/failed": ["B60205", "Shipwright gave up; add the watch label to try again"],
};
const PLAIN = ["C5DEF5", "Set by Shipwright"] as const;

interface MissingLabel {
  readonly label: string;
  /** The flags that make it, or null when the call only takes it off. */
  readonly create: readonly string[] | null;
  /** The call without it. Empty when it has nothing left to change. */
  readonly without: readonly string[];
}

/**
 * The label that `gh` refused because the repository does not have it. `gh` names one at a time,
 * and refuses to take off a label that does not exist, too.
 */
function missingLabel(args: readonly string[], stderr: string): MissingLabel | null {
  const label = /'([^']+)' not found/.exec(stderr)?.[1];
  const at = args.findIndex((arg, i) => arg === label && args[i - 1]?.endsWith("-label"));
  const adds = args.some((arg, i) => arg === label && ADDS.has(args[i - 1] ?? ""));
  if (label === undefined || (at < 0 && !adds)) return null;
  const [color, text] = LOOK[label] ?? PLAIN;
  const create = [label, "--color", color, "--description", text];
  if (adds) return { label, create, without: args };
  const without = args.filter((_, i) => i !== at && i !== at - 1);
  return { label, create: null, without: without.some((a) => a.endsWith("-label")) ? without : [] };
}

type Answer = Promise<Result<string, AdapterError>>;

/** Runs a `gh` call that names labels, and makes each one that the repository lacks, once. */
export async function withLabels(
  args: readonly string[],
  gh: (args: readonly string[]) => Answer,
  makeLabel: (flags: readonly string[]) => Answer,
): Answer {
  const seen = new Set<string>();
  let now = args;
  while (now.length > 0) {
    const r = await gh(now);
    const missing = r.ok ? null : missingLabel(now, r.error.message);
    if (!missing || seen.has(missing.label)) return r;
    seen.add(missing.label);
    now = missing.without;
    if (!missing.create) continue;
    const made = await makeLabel(missing.create);
    if (!made.ok && !/already exists/i.test(made.error.message)) return made;
  }
  return ok("");
}

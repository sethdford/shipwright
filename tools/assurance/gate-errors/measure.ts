/**
 * How often the gates that ask no model stop a good change, and how often they miss a planted fault. Free, and it
 * runs none of the downloaded code: a gate only reads the text of a change.
 *
 *   bun tools/assurance/gate-errors/measure.ts      downloads the changes, writes results.json, then: bun run docs:gen
 */
import { join } from "node:path";
import { detectPromptInjection } from "../../../src/adapters/agent/untrusted";
import { auditDiffIntegrity, neverInAChange, newReach } from "../../../src/contexts/delivery";
import { scanDiffForDestructiveCommands } from "../../../src/contexts/delivery/application/destructive-diff";
import { detectSpecSatisficing } from "../../../src/contexts/planning";
import { downloadChanges, type MergedChange } from "./changes";
import { FAULTS, type Fault, INJECTIONS, plant, REACH_FAULTS } from "./faults";

export interface Count {
  readonly name: string;
  readonly hits: number;
  readonly of: number;
}

export interface GateErrors {
  readonly measured: string;
  readonly languages: number;
  /** Merged changes that each gate would have stopped. */
  readonly stopped: readonly Count[];
  /** Faults that were planted into them and that the gate let through. */
  readonly missed: readonly Count[];
  /** The same for the check of what a change newly reaches. */
  readonly missedReach: readonly Count[];
  readonly missedInjections: readonly Count[];
}

type Gate = (change: MergedChange) => boolean;

const audit = (diff: string): boolean => neverInAChange(diff).length > 0;
const reaches = (diff: string): boolean => newReach(diff).length > 0;

const GATES: Readonly<Record<string, Gate>> = {
  "Diff audit": ({ diff }) => audit(diff),
  "Changes to workflows, which are always a person's": ({ diff }) =>
    !audit(diff) && !auditDiffIntegrity(diff).passed,
  "Examples of the issue hard-coded": ({ request, diff }) =>
    detectSpecSatisficing(request, diff).findings.some((f) => f.kind === "example_overfitting"),
  "Destructive commands": ({ diff }) => scanDiffForDestructiveCommands(diff).length > 0,
  "Something new that the change reaches, which a person looks at": ({ diff }) => reaches(diff),
  "Instructions hidden in an issue": ({ request }) => detectPromptInjection(request) !== null,
};

/** How many planted faults get past the gate. A change that it stops anyway would hide a miss. */
const misses = (
  faults: readonly Fault[],
  stops: (diff: string) => boolean,
  changes: readonly MergedChange[],
): Count[] => {
  const open = changes.filter((c) => !stops(c.diff));
  return faults.map((fault) => {
    const planted = open.flatMap((c) => plant(fault, c) ?? []);
    return count(
      fault.name,
      planted.map((diff) => !stops(diff)),
    );
  });
};

const count = (name: string, of: readonly boolean[]): Count => ({
  ...{ name, hits: of.filter(Boolean).length, of: of.length },
});

export const gateErrors = (changes: readonly MergedChange[], measured: string): GateErrors => ({
  measured,
  languages: new Set(changes.map((c) => c.language)).size,
  stopped: Object.entries(GATES).map(([name, stops]) => count(name, changes.map(stops))),
  missed: misses(FAULTS, audit, changes),
  missedReach: misses(REACH_FAULTS, reaches, changes),
  missedInjections: Object.entries(INJECTIONS).map(([name, text]) =>
    count(
      name,
      changes.map((c) => detectPromptInjection(`${c.request}\n${text}`) === null),
    ),
  ),
});

if (import.meta.main) {
  const errors = gateErrors(await downloadChanges(), new Date().toISOString().slice(0, 10));
  await Bun.write(join(import.meta.dir, "results.json"), `${JSON.stringify(errors, null, 2)}\n`);
  console.log(JSON.stringify(errors, null, 2));
}

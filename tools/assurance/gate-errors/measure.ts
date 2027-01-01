/**
 * How often the gates that ask no model stop a good change, and how often they miss a planted fault. Free, and it
 * runs none of the downloaded code: a gate only reads the text of a change.
 *
 *   bun tools/assurance/gate-errors/measure.ts      downloads the changes, writes results.json, then: bun run docs:gen
 */
import { join } from "node:path";
import { detectPromptInjection } from "../../../src/adapters/agent/untrusted";
import { auditDiffIntegrity, neverInAChange } from "../../../src/contexts/delivery";
import { scanDiffForDestructiveCommands } from "../../../src/contexts/delivery/application/destructive-diff";
import { detectSpecSatisficing } from "../../../src/contexts/planning";
import { downloadChanges, type MergedChange } from "./changes";
import { FAULTS, INJECTIONS, plant } from "./faults";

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
  readonly missedInjections: readonly Count[];
}

type Gate = (change: MergedChange) => boolean;

const audit = (diff: string): boolean => neverInAChange(diff).length > 0;

const GATES: Readonly<Record<string, Gate>> = {
  "Diff audit": ({ diff }) => audit(diff),
  "Changes to workflows, which are always a person's": ({ diff }) =>
    !audit(diff) && !auditDiffIntegrity(diff).passed,
  "Examples of the issue hard-coded": ({ request, diff }) =>
    detectSpecSatisficing(request, diff).findings.some((f) => f.kind === "example_overfitting"),
  "Destructive commands": ({ diff }) => scanDiffForDestructiveCommands(diff).length > 0,
  "Instructions hidden in an issue": ({ request }) => detectPromptInjection(request) !== null,
};

const count = (name: string, of: readonly boolean[]): Count => ({
  ...{ name, hits: of.filter(Boolean).length, of: of.length },
});

export const gateErrors = (changes: readonly MergedChange[], measured: string): GateErrors => ({
  measured,
  languages: new Set(changes.map((c) => c.language)).size,
  stopped: Object.entries(GATES).map(([name, stops]) => count(name, changes.map(stops))),
  missed: FAULTS.map((fault) =>
    count(
      fault.name,
      // A change that the audit stops anyway would hide a miss.
      changes
        .filter((c) => !audit(c.diff))
        .flatMap((c) => plant(fault, c) ?? [])
        .map((diff) => !audit(diff)),
    ),
  ),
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

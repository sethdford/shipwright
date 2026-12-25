import { describe, expect, test } from "bun:test";
import { inferTierFromComplexity } from "../contexts/delivery";
import {
  assessIssue,
  type IssueText,
  runIntelligence,
  SIZE_SCALE,
  tierFromPoints,
} from "../contexts/intelligence";
import { runPm, runTriage, type TriagePort } from "../contexts/planning";
import type { WorkspaceStore } from "../shared/kernel/ports";
import { ok } from "../shared/kernel/result";
import { captureIO } from "./cli-harness";

/** Every command that sizes an issue gives the same answer about it (ADR-0069). */

const ISSUES: readonly IssueText[] = [
  { title: "docs: typo in the README", body: "", labels: [] },
  { title: "Login hangs", body: "It never returns.", labels: ["bug"] },
  { title: "Something", body: "", labels: [] },
  { title: "Rewrite auth storage", body: "database migration", labels: ["refactor"] },
  { title: "Redesign", body: "- [ ] a\n".repeat(12), labels: ["refactor"] },
  { title: "Small one", body: "", labels: ["size/XL"] },
];

const workspace = (issue: IssueText): WorkspaceStore =>
  ({
    home: "/h",
    cwd: "/c",
    env: {},
    readText: async () => null,
    writeText: async () => {},
    appendText: async () => {},
    run: async () => ({ exitCode: 0, stdout: JSON.stringify(issue), stderr: "" }),
  }) as unknown as WorkspaceStore;

const noRouting = () => {
  throw new Error("sizing an issue asks no model and reads no routing log");
};

const triagePort = (issue: IssueText): TriagePort => ({
  agent: { decide: noRouting },
  refusal: () => null,
  unavailableReason: () => null,
  viewIssue: async (number) => ok({ number, ...issue }),
  listOpenIssues: async () => ok([]),
  addLabels: async () => ok(undefined),
  recordEvent: async () => {},
});

describe("one size for one issue", () => {
  for (const issue of ISSUES) {
    test(`${issue.title}: triage, pm and intelligence agree with the router`, async () => {
      const { points, effort, risk } = assessIssue(issue);
      const triaged = JSON.parse((await runTriage(["analyze", "7"], triagePort(issue))).stdout);
      expect(triaged).toMatchObject({ effort, risk: risk.level });

      const pm = captureIO();
      await runPm(["analyze", "7"], workspace(issue), pm);
      const planned = JSON.parse(pm.outLines.join("\n"));
      expect(planned).toMatchObject({ complexity: points, effort, risk: risk.level });

      const io = captureIO();
      await runIntelligence(["analyze", JSON.stringify(issue)], workspace(issue), io, noRouting);
      const analyzed = JSON.parse(io.outLines.join("\n"));
      expect(analyzed).toMatchObject({ complexity: points, effort, risk_level: risk.level });
    });

    test(`${issue.title}: the labels that triage writes do not change its size`, async () => {
      const first = JSON.parse((await runTriage(["analyze", "7"], triagePort(issue))).stdout);
      const labelled = { ...issue, labels: [...issue.labels, ...first.suggested_labels] };
      const second = JSON.parse((await runTriage(["analyze", "7"], triagePort(labelled))).stdout);
      expect(second.suggested_labels).toEqual(first.suggested_labels);
    });
  }

  test("the team planner reads a complexity like the sizer does", () => {
    for (let points = 1; points <= 10; points++) {
      expect(inferTierFromComplexity(points, [])).toBe(SIZE_SCALE[tierFromPoints(points)].effort);
    }
  });
});

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadV7ZeroReviewScorecard } from "./v7-zero-review.js";

describe("loadV7ZeroReviewScorecard (v7.0)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("returns all 6 v7.0 pillars with 6 Z3 theorems and <250-LOC PCC kernel metadata", () => {
    const home = mkdtempSync(join(tmpdir(), "sw-v7-card-"));
    dirs.push(home);
    const card = loadV7ZeroReviewScorecard(home);
    expect(card.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(card.z3Theorems).toBe(6);
    expect(card.pccKernelMaxLoc).toBe(250);
    expect(card.pccGates).toBe(8);
    expect(card.pillars).toHaveLength(6);
    // Nothing was recorded, so nothing is claimed.
    expect(card.recordedPccVerdicts).toBe(0);
    expect(card.autoMergeRatePct).toBeNull();
    expect(card.satisfixAvgCoveragePct).toBeNull();
    expect(card.shadowEquivalencePct).toBeNull();
    expect(card.canaryStagePct).toBeNull();
    expect(card.pillars.map((p) => p.status)).toEqual(Array(6).fill("available"));
  });

  it("reflects persisted pcc/shadow/canary state files when present", () => {
    const home = mkdtempSync(join(tmpdir(), "sw-v7-card-state-"));
    dirs.push(home);
    const swDir = join(home, ".shipwright");
    mkdirSync(swDir, { recursive: true });
    writeFileSync(join(swDir, "pcc-latest.json"), JSON.stringify({ recordedVerdicts: 12, autoMergeRatePct: 92, satisfixCoveragePct: 100 }));
    writeFileSync(join(swDir, "canary-latest.json"), JSON.stringify({ nextStage: 50 }));
    const card = loadV7ZeroReviewScorecard(home);
    expect(card.recordedPccVerdicts).toBe(12);
    expect(card.autoMergeRatePct).toBe(92);
    expect(card.canaryStagePct).toBe(50);
    expect(card.shadowEquivalencePct).toBeNull();
    const active = card.pillars.filter((p) => p.status === "active").map((p) => p.id);
    expect(active).toEqual(["P2_SATISFIX", "P5_PCC_KERNEL", "P6_PROGRESSIVE_CANARY"]);
  });
});

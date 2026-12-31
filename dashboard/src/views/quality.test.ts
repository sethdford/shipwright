import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../core/api";
import type { QualitySummary } from "../types/api";
import { __test, qualityView } from "./quality";

const empty = (): QualitySummary => ({
  generatedAt: "2026-11-26T12:00:00Z",
  windowDays: 30,
  scorecard: { available: false, savedAt: null, card: null, truncated: false },
  router: { decisions: 0, runs: 0, open: 0, byMode: { shadow: 0, apply: 0 }, tiers: [], recent: [] },
  verifier: {
    model: {
      available: false, source: null, trainedAt: null, evidence: null, trusted: false,
      untrustedReason: "no trained model",
    },
    gate: { counts: {}, recent: [] },
  },
  tournament: { counts: {}, recent: [] },
  acceptance: { counts: {}, recent: [] },
  governance: { counts: {}, recent: [] },
  safety: { counts: {}, recent: [] },
  repoModel: { counts: {}, recent: [] },
  cost: { runs: 0, totalUsd: 0, reported: 0, estimated: 0, unknownSource: 0, withPr: 0, recent: [] },
});

describe("quality view", () => {
  it("says what to run when nothing has been recorded", () => {
    const html = __test.render(empty());
    expect(html).toContain("shipwright scorecard --format json");
    expect(html).toContain("No tournament builds in this period.");
    expect(html).toContain("advisory: no trained model");
  });

  it("renders the scorecard, router and cost, escaping recorded text", () => {
    const q = empty();
    q.scorecard = {
      available: true, savedAt: "2026-11-26T09:00:00Z", truncated: false,
      card: { closed: 10, merged: 2, mergeRate: 0.2, cleanMergeRate: 0.1, revertRate: 0,
        medianHoursToMerge: 5, costPerMergeUsd: null, windowDays: 365 },
    };
    q.router = {
      decisions: 1, runs: 1, open: 0, byMode: { shadow: 1, apply: 0 },
      tiers: [{ tier: "medium", runs: 1, successes: 1, successRate: 1, costPerSuccessUsd: 4 }],
      recent: [{ at: "2026-11-26T10:00:00Z", issue: 7, mode: "shadow", tier: "medium",
        template: "<b>x</b>", model: "opus", effort: "high", attempts: 1, result: "success",
        costUsd: 4, pr: 9 }],
    };
    q.cost = { runs: 1, totalUsd: 4, reported: 1, estimated: 0, unknownSource: 0, withPr: 1,
      recent: [{ ts: "2026-11-26T11:00:00Z", issue: 7, pr: 9, cost_usd: 4, cost_source: "reported" }] };
    const html = __test.render(q);
    expect(html).toContain("20% (2/10)");
    expect(html).toContain("Cost per merged PR");
    expect(html).toContain("unknown");
    expect(html).toContain("$4.00");
    expect(html).not.toContain("<b>x</b>");
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
  });
});

describe("quality view, opened more than once", () => {
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const panel = () => document.getElementById("panel-quality") as HTMLElement;
  const studio = () => panel().querySelector("[data-frontier-studio]");
  let answers: ((q: QualitySummary) => void)[] = [];

  beforeEach(() => {
    answers = [];
    document.body.innerHTML = '<div id="panel-quality"></div>';
    vi.spyOn(api, "fetchQuality").mockImplementation(() => new Promise((r) => answers.push(r)));
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 503 })));
  });

  afterEach(() => {
    qualityView.destroy();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("does not show the last visit's cards while the new ones load", async () => {
    qualityView.init();
    answers[0]?.(empty());
    await settle();
    expect(studio()).toBeTruthy();

    qualityView.destroy();
    qualityView.init();
    expect(studio()).toBeNull();
    expect(panel().textContent).toContain("Loading quality data");

    answers[1]?.(empty());
    await settle();
    expect(studio()).toBeTruthy();
  });

  it("ignores an answer to a visit that is over", async () => {
    qualityView.init();
    qualityView.destroy();
    answers[0]?.(empty());
    await settle();
    expect(studio()).toBeNull();

    qualityView.init();
    qualityView.destroy();
    qualityView.init();
    answers[2]?.(empty());
    await settle();
    const shown = studio();
    expect(shown).toBeTruthy();
    answers[1]?.(empty());
    await settle();
    expect(studio()).toBe(shown);
  });
});

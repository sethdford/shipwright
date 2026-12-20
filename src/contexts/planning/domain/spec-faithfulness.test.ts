import { describe, expect, it } from "bun:test";
import { evaluateSpecFaithfulness, type FaithfulnessCase } from "./spec-faithfulness";

describe("4-Bucket Executable Spec Faithfulness Gate (Verus-SpecGym)", () => {
  it("passes 100% FAITHFUL when spec accurately accepts valid states and rejects invalid/buggy ones", () => {
    const md = [
      "- refund_amount <= order_total - prior_refunds",
      "- refund_amount must be at least 1",
      "- Order cannot transition from cancelled to shipped",
    ].join("\n");
    const cases: FaithfulnessCase[] = [
      {
        id: "C1",
        bucket: "pre_comp",
        description: "valid refund",
        values: { refund_amount: 50, order_total: 100, prior_refunds: 20 },
      },
      {
        id: "C2",
        bucket: "pre_sound",
        description: "zero refund rejected",
        values: { refund_amount: 0, order_total: 100, prior_refunds: 0 },
      },
      {
        id: "C3",
        bucket: "post_comp",
        description: "valid FSM",
        values: { tr_cancelled_to_shipped: 0 },
      },
      {
        id: "C4",
        bucket: "post_sound",
        description: "over-refund rejected",
        values: { refund_amount: 90, order_total: 100, prior_refunds: 20 },
      },
    ];
    const report = evaluateSpecFaithfulness(md, cases, "refund.md");
    expect(report.verdict).toBe("FAITHFUL");
    expect(report.faithfulnessPct).toBe(100);
    expect(report.failures).toEqual([]);
  });

  it("catches weak/unfaithful spec that accepts buggy post_sound output", () => {
    // Missing relational cap: only says refund_amount >= 1, silently allowing refund > order_total!
    const weakSpec = "- refund_amount must be at least 1\n";
    const cases: FaithfulnessCase[] = [
      {
        id: "C1",
        bucket: "pre_comp",
        description: "valid refund",
        values: { refund_amount: 50, order_total: 100 },
      },
      {
        id: "C2",
        bucket: "post_sound",
        description: "buggy over-refund must be rejected",
        values: { refund_amount: 9999, order_total: 100 },
      },
    ];
    const report = evaluateSpecFaithfulness(weakSpec, cases, "weak.md");
    expect(report.verdict).toBe("UNFAITHFUL");
    expect(report.faithfulnessPct).toBe(50);
    expect(report.failures[0]?.id).toBe("C2");
    expect(report.failures[0]?.actualAccept).toBe(true);
  });

  it("auto-synthesizes 4-bucket probes and fails closed on specs with zero formal constraints", () => {
    const auto = evaluateSpecFaithfulness(
      "- timeout_ms <= 500\n- Order cannot transition from cancelled to shipped",
    );
    expect(auto.verdict).toBe("FAITHFUL");
    expect(auto.totalCases).toBe(4);

    const proseOnly = evaluateSpecFaithfulness("- Make the app really nice and clean");
    expect(proseOnly.verdict).toBe("UNFAITHFUL");
    expect(proseOnly.totalCases).toBe(0);
  });
});

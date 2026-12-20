import { describe, expect, test } from "bun:test";
import {
  type CampaignManifest,
  planReleaseCampaign,
  planStackedRollbackAndRebase,
  verifyCampaignContracts,
} from "./campaign";

const SAMPLE_CAMPAIGN: CampaignManifest = {
  id: "rel-v8-auth",
  title: "Auth v2 Multi-PR Migration",
  prs: [
    {
      id: "pr-1",
      title: "Add AuthTokenV2 schema",
      dependsOn: [],
      ownedPaths: ["src/shared/auth-schema.ts"],
      exportedContracts: ["AuthTokenV2", "verifyTokenV2"],
      consumedContracts: [],
    },
    {
      id: "pr-2",
      title: "Adopt verifyTokenV2 in API gateway",
      dependsOn: ["pr-1"],
      ownedPaths: ["src/gateway/"],
      exportedContracts: ["GatewaySessionV2"],
      consumedContracts: ["verifyTokenV2"],
    },
    {
      id: "pr-3",
      title: "Adopt AuthTokenV2 in CLI",
      dependsOn: ["pr-1"],
      ownedPaths: ["src/cli/auth/"],
      exportedContracts: [],
      consumedContracts: ["AuthTokenV2"],
    },
    {
      id: "pr-4",
      title: "Update gateway telemetry",
      dependsOn: ["pr-1"],
      ownedPaths: ["src/gateway/metrics.ts"],
      exportedContracts: [],
      consumedContracts: ["AuthTokenV2"],
    },
  ],
};

describe("SWE-EVO Multi-PR Release Campaign Engine (arXiv:2512.18470)", () => {
  test("plans topological waves, isolates overlapping ownedPaths, and rejects dependency cycles", () => {
    const plan = planReleaseCampaign(SAMPLE_CAMPAIGN);
    expect(plan.valid).toBe(true);
    expect(plan.waves[0]?.prIds).toEqual(["pr-1"]);
    // pr-2 (src/gateway/) and pr-4 (src/gateway/metrics.ts) overlap -> separated into different waves!
    expect(plan.waves[1]?.prIds).toEqual(["pr-2", "pr-3"]);
    expect(plan.waves[2]?.prIds).toEqual(["pr-4"]);

    const cyclic: CampaignManifest = {
      id: "bad-cycle",
      title: "Cycle",
      prs: [
        {
          id: "a",
          title: "A",
          dependsOn: ["b"],
          ownedPaths: ["a.ts"],
          exportedContracts: [],
          consumedContracts: [],
        },
        {
          id: "b",
          title: "B",
          dependsOn: ["a"],
          ownedPaths: ["b.ts"],
          exportedContracts: [],
          consumedContracts: [],
        },
      ],
    };
    const bad = planReleaseCampaign(cyclic);
    expect(bad.valid).toBe(false);
    expect(bad.errors.some((e) => e.includes("cycle"))).toBe(true);
  });

  test("fails closed when an upstream PR breaks a downstream consumed ABI contract", () => {
    const ok = verifyCampaignContracts(SAMPLE_CAMPAIGN, {
      "pr-1": ["AuthTokenV2", "verifyTokenV2"],
      "pr-2": ["GatewaySessionV2"],
    });
    expect(ok.verdict).toBe("PASS");

    const broken = verifyCampaignContracts(SAMPLE_CAMPAIGN, {
      "pr-1": ["AuthTokenV2"], // dropped verifyTokenV2!
    });
    expect(broken.verdict).toBe("BROKEN_CONTRACT");
    expect(broken.impactedPrIds).toEqual(["pr-2"]);
  });

  test("computes minimal safe stacked rollback and rebase plan preserving unrelated PRs", () => {
    const rollback = planStackedRollbackAndRebase(SAMPLE_CAMPAIGN, "pr-1");
    expect(rollback.revertPrIds[rollback.revertPrIds.length - 1]).toBe("pr-1");
    expect(rollback.rebasePrIds).toEqual(["pr-2", "pr-3", "pr-4"]);
    expect(rollback.safeKeepPrIds).toEqual([]);

    const partial = planStackedRollbackAndRebase(SAMPLE_CAMPAIGN, "pr-2");
    expect(partial.revertPrIds).toEqual(["pr-2"]);
    expect(partial.safeKeepPrIds).toContain("pr-1");
    expect(partial.safeKeepPrIds).toContain("pr-3");
  });
});

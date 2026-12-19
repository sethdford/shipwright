import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv } from "../../src/testing/test-env";
import {
  type BashFeatureEntry,
  checkProbeRatchet,
  countProbes,
  verifyFeatureManifest,
} from "./bash-feature-ratchet";

describe("bash-feature-ratchet (#8816)", () => {
  test("fails when a listed feature's function is missing from its module", () => {
    const env = createTestEnv();
    try {
      mkdirSync(join(env.home, "scripts/lib"), { recursive: true });
      writeFileSync(join(env.home, "scripts/lib/demo.sh"), "other_fn() { echo ok; }\n");
      const entries: BashFeatureEntry[] = [
        {
          name: "arch-ctx",
          module: "scripts/lib/demo.sh",
          function: "gather_architecture_context",
          flag: "SW_ARCH",
        },
      ];
      const errors = verifyFeatureManifest(entries, env.home);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain("gather_architecture_context");
    } finally {
      env.cleanup();
    }
  });

  test("ratchet blocks new silent type probes above baseline", () => {
    const count = countProbes("type my_fn >/dev/null 2>&1 && my_fn\n# type ignored >/dev/null\n");
    expect(count).toBe(1);
    const violations = checkProbeRatchet({ "scripts/lib/new.sh": 1 }, {});
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("baseline 0");
    expect(checkProbeRatchet({ "scripts/lib/old.sh": 2 }, { "scripts/lib/old.sh": 2 })).toEqual([]);
  });

  test("repo scripts/lib/pipeline-features.json loads cleanly with all listed functions present", () => {
    const entries = JSON.parse(
      readFileSync("scripts/lib/pipeline-features.json", "utf8"),
    ) as BashFeatureEntry[];
    expect(entries.length).toBeGreaterThanOrEqual(8);
    expect(verifyFeatureManifest(entries)).toEqual([]);
  });
});

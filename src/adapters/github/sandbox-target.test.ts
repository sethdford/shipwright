import { describe, expect, test } from "bun:test";
import { resolveSandboxTarget, SANDBOX_REPO } from "./sandbox-target";

describe("resolveSandboxTarget (W2-22, #8638)", () => {
  test("accepts only the allowlisted sandbox repository with SANDBOX_GH_TOKEN", () => {
    const okTarget = resolveSandboxTarget(SANDBOX_REPO, { SANDBOX_GH_TOKEN: "pat_sandbox" });
    expect(okTarget.ok && okTarget.value).toEqual({ repo: SANDBOX_REPO, token: "pat_sandbox" });
  });

  test("rejects production repo and never falls back to GH_TOKEN/GITHUB_TOKEN", () => {
    const prod = resolveSandboxTarget("sethdford/shipwright", { SANDBOX_GH_TOKEN: "pat_sandbox" });
    expect(prod.ok).toBe(false);

    const noSandboxTok = resolveSandboxTarget(SANDBOX_REPO, {
      GH_TOKEN: "prod_tok",
      GITHUB_TOKEN: "prod_tok_2",
    });
    expect(noSandboxTok.ok).toBe(false);
    if (!noSandboxTok.ok) expect(noSandboxTok.error.kind).toBe("auth");
  });
});

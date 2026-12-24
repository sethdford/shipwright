import { describe, expect, test } from "bun:test";
import { branchRejectedReason } from "./push-rejection";

describe("branchRejectedReason", () => {
  test("AC-1: non-fast-forward becomes one actionable line naming the branch", () => {
    for (const branch of ["feat/issue-119-x", "fix/other"]) {
      const e = {
        kind: "failed" as const,
        message: ` ! [rejected]          HEAD -> ${branch} (non-fast-forward)\nerror: failed`,
      };
      const r = branchRejectedReason(branch, e);
      expect(r?.kind).toBe("failed");
      expect(r?.message).not.toContain("\n");
      expect(r?.message).toContain(branch);
      expect(r?.message).toContain(`git push origin --delete ${branch}`);
      expect(r?.message).toContain("rejected");
    }
  });

  test("AC-1: fetch first and stale info are recognised too", () => {
    for (const m of ["! [rejected] HEAD -> b (fetch first)", "! [rejected] b (stale info)"]) {
      expect(branchRejectedReason("b", { kind: "failed", message: m })).not.toBeNull();
    }
  });

  test("AC-2: auth, 403 and transient errors are not rewritten", () => {
    for (const m of [
      "remote: Permission denied (403)",
      "fatal: Authentication failed",
      "timed out",
    ]) {
      expect(branchRejectedReason("b", { kind: "failed", message: m })).toBeNull();
    }
  });
});

import type { AdapterError } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";

/** Allowlisted private sandbox repository for live E2E and eval runs (W2-22, #8638). */
export const SANDBOX_REPO = "sethdford/shipwright-sandbox";
export const SANDBOX_TOKEN_ENV = "SANDBOX_GH_TOKEN";

export interface SandboxTarget {
  readonly repo: string;
  readonly token: string;
}

/**
 * Validates that a live E2E/eval target is strictly the private sandbox repository and holds
 * its dedicated `SANDBOX_GH_TOKEN` (never falling back to `GH_TOKEN` or `GITHUB_TOKEN`).
 */
export function resolveSandboxTarget(
  targetRepo: string,
  env: Readonly<Record<string, string | undefined>>,
  allowlist: readonly string[] = [SANDBOX_REPO],
): Result<SandboxTarget, AdapterError> {
  const repo = targetRepo.trim();
  if (!allowlist.includes(repo)) {
    return err({
      kind: "failed",
      message: `sandbox target "${repo}" is not in allowlist (${allowlist.join(", ")})`,
    });
  }
  const token = env[SANDBOX_TOKEN_ENV]?.trim();
  if (!token) {
    return err({
      kind: "auth",
      message: `${SANDBOX_TOKEN_ENV} is required for sandbox runs (never falls back to GH_TOKEN/GITHUB_TOKEN)`,
    });
  }
  return ok({ repo, token });
}

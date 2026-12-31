import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PatchFile, PatchHandoffPort, PatchLanding } from "../../contexts/delivery";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { runOrFail } from "../process/run-or-fail";
import { definedEnv } from "./git-loop-ops";
import { EXPORT_AND_JUDGE, patchFiles, recordsInTheWay, refusePatch } from "./patch-judge";

const HANDOFF_TIMEOUT_MS = 120_000;
/**
 * Writes the patch of clone `$1` against commit `$2` of `$3` to `$4`, and applies it to clone `$5`.
 * With `--index`, because git 2.43 crashes in a plain `apply` that has an `--attr-source`.
 */
const CARRY_OVER = [
  'handoff_export "$1" "$2" "$3" "$4"',
  'if [[ -s "$4" ]]; then _handoff_in "$5" apply --index --binary --whitespace=nowarn "$4"; fi',
].join("\n");
const COPY_TIMEOUT_MS = 600_000;

/**
 * ADR-0011 patch handoff adapter delegating to `scripts/lib/patch-handoff.sh`.
 * Runs agent builds in a disposable clone (`handoff_prepare`) and crosses back into the trusted
 * checkout only via `handoff_export` -> `handoff_judge` -> `handoff_apply`.
 */
export class ScriptPatchHandoff implements PatchHandoffPort {
  private readonly env: Readonly<Record<string, string>>;

  constructor(
    private readonly runner: ProcessRunner,
    env: Readonly<Record<string, string | undefined>>,
    private readonly scriptDir: string,
    private readonly fallbackScriptDir?: string,
  ) {
    this.env = definedEnv(env);
  }

  async prepare(trustedRepo: string, baseSha: string): Promise<Result<string, AdapterError>> {
    const lib = this.libPath();
    if (!existsSync(lib)) {
      return err({ kind: "not_found", message: `patch-handoff.sh not found at ${lib}` });
    }
    const parent = mkdtempSync(join(tmpdir(), "sw-build-"));
    const agentDir = join(parent, "agent");
    const r = await runOrFail(this.runner, {
      argv: [
        "bash",
        "-c",
        'set -euo pipefail; source "$1"; handoff_prepare "$2" "$3" "$4"',
        "_",
        lib,
        trustedRepo,
        baseSha,
        agentDir,
      ],
      env: this.env,
      timeoutMs: HANDOFF_TIMEOUT_MS,
    });
    if (r.exitCode !== 0) {
      rmSync(parent, { recursive: true, force: true });
      return err({
        kind: "failed",
        message: r.stderr.trim() || r.stdout.trim() || "handoff_prepare failed",
      });
    }
    return ok(agentDir);
  }

  async carryOver(
    trustedRepo: string,
    baseSha: string,
    agentDir: string,
    head: string,
  ): Promise<Result<string, AdapterError>> {
    const clone = await this.prepare(trustedRepo, head);
    if (!clone.ok) return clone;
    const patch = join(dirname(clone.value), "carried.patch");
    const moved = await this.bash(CARRY_OVER, [agentDir, baseSha, trustedRepo, patch, clone.value]);
    if (moved.ok) return clone;
    await this.cleanup(clone.value);
    return moved;
  }

  async linkDependencies(trustedRepo: string, agentDir: string): Promise<void> {
    const lib = join(dirname(this.libPath()), "test-sandbox.sh");
    if (!existsSync(lib)) return;
    const copy = 'set -euo pipefail; source "$1"; _test_sandbox_copy_deps "$2" "$3"';
    const argv = ["bash", "-c", copy, "_", lib, trustedRepo, agentDir];
    await runOrFail(this.runner, { argv, env: this.env, timeoutMs: COPY_TIMEOUT_MS });
  }

  async exportAndApply(
    trustedRepo: string,
    baseSha: string,
    agentDir: string,
    commitMessage: string,
    refuse?: (files: readonly PatchFile[], patch: string) => string | null,
  ): Promise<Result<PatchLanding, AdapterError>> {
    const dir = mkdtempSync(join(tmpdir(), "sw-patch-"));
    try {
      const patch = join(dir, "agent.patch");
      const { facts, leftOut } = await this.judged([agentDir, baseSha, trustedRepo, patch]);
      if (!facts.ok) return facts;
      if (facts.value === "EMPTY") return ok({ applied: false });
      const refusal =
        refusePatch(facts.value, baseSha) ??
        refuse?.(patchFiles(facts.value), readFileSync(patch, "utf8")) ??
        null;
      if (refusal) return err({ kind: "failed", message: refusal });
      const landed = await this.bash('handoff_apply "$1" "$2" "$3" "$4"', [
        trustedRepo,
        baseSha,
        patch,
        commitMessage,
      ]);
      if (!landed.ok) return landed;
      const sha = landed.value.split("\n").pop()?.trim() ?? "";
      return ok({ applied: true, sha, ...(leftOut.length > 0 ? { leftOut } : {}) });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async protectedPaths(): Promise<readonly string[]> {
    const listed = await this.bash('printf "%s\\n" "$HANDOFF_PROTECTED"', []);
    return listed.ok ? listed.value.split("\n").filter(Boolean) : [];
  }

  /** The patch and what the judge says. Decision records that alone keep it out are left out of it. */
  private async judged(args: readonly string[]) {
    const facts = await this.bash(EXPORT_AND_JUDGE, args);
    const leftOut = facts.ok ? recordsInTheWay(facts.value) : [];
    if (leftOut.length === 0) return { facts, leftOut };
    const env = { ...this.env, HANDOFF_LEAVE_OUT_RECORDS: "true" };
    return { facts: await this.bash(EXPORT_AND_JUDGE, args, env), leftOut };
  }

  /** Runs a script with patch-handoff.sh loaded. `args` are data: "$1", "$2" and so on. */
  private async bash(
    script: string,
    args: readonly string[],
    env = this.env,
  ): Promise<Result<string, AdapterError>> {
    const load = 'set -euo pipefail; source "$1"; shift; ';
    const r = await runOrFail(this.runner, {
      argv: ["bash", "-c", load + script, "_", this.libPath(), ...args],
      env,
      timeoutMs: HANDOFF_TIMEOUT_MS,
    });
    if (r.exitCode === 0) return ok(r.stdout.trim());
    const message = r.stderr.trim() || r.stdout.trim() || "patch handoff failed";
    return err({ kind: "failed", message });
  }

  async cleanup(agentDir: string): Promise<void> {
    rmSync(dirname(agentDir), { recursive: true, force: true });
  }

  private libPath(): string {
    const primary = join(this.scriptDir, "lib", "patch-handoff.sh");
    if (existsSync(primary) || !this.fallbackScriptDir) return primary;
    return join(this.fallbackScriptDir, "lib", "patch-handoff.sh");
  }
}

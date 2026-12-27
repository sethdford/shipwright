import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AcceptanceGateResult,
  AcceptancePrepared,
  AcceptancePrepareRequest,
  AcceptanceRequest,
  LockedTestsResult,
  PipelineAcceptancePort,
} from "../../contexts/delivery";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { testEnv } from "../process/bash-command-runner";
import { runOrFail } from "../process/run-or-fail";

// Three attempts, each a writer call of up to 10 min and a red run of up to 5 min per test file.
const PREPARE_TIMEOUT_MS = 5_400_000;
const GATE_TIMEOUT_MS = 1_800_000;

const PREPARED = new Set(["locked", "not_testable", "failed"]);
const GATED = new Set(["passed", "warned", "failed", "none"]);

/**
 * ADR-0015 acceptance tests through `scripts/lib/acceptance-exec.sh`, which owns the trust
 * mechanics: the writer works in a disposable clone, its files pass the patch judge, and every test
 * runs in a disposable sandbox without credentials.
 */
export class ScriptAcceptance implements PipelineAcceptancePort {
  private readonly env: Readonly<Record<string, string>>;

  constructor(
    private readonly runner: ProcessRunner,
    env: Readonly<Record<string, string | undefined>>,
    private readonly libDir: string,
  ) {
    this.env = testEnv(env);
  }

  async prepare(req: AcceptancePrepareRequest): Promise<Result<AcceptancePrepared, AdapterError>> {
    const command = this.env.SW_ACCEPTANCE_COMMAND || JSON.stringify(req.command ?? "");
    const extra = {
      GOAL: req.goal,
      ISSUE_BODY: req.issueBody,
      ...(req.model ? { CLAUDE_MODEL: req.model } : {}),
      SW_ACCEPTANCE_COMMAND: command === '""' ? "" : command,
      SW_ACCEPTANCE_FORMAT_CMD: req.formatCmd ?? "",
      SW_ACCEPTANCE_RULES_CMD: req.rulesCmd ?? "",
      SW_ACCEPTANCE_MAX_LINES: String(req.maxTestLines ?? 0),
      ...(req.objection ? { ACCEPTANCE_OBJECTION: req.objection } : {}),
    };
    const args = ["--test-cmd", req.testCmd];
    const r = await this.run("prepare", req, extra, args, PREPARE_TIMEOUT_MS);
    if (!r.ok) return r;
    const { outcome: o, log } = r.value;
    const status = String(o.status);
    if (!PREPARED.has(status)) return unexpected(status);
    return ok({
      status: status as AcceptancePrepared["status"],
      detail: String(o.detail ?? ""),
      brief: String(o.brief ?? ""),
      tests: Array.isArray(o.tests) ? o.tests.map(String) : [],
      ...(o.lockFile ? { lockFile: String(o.lockFile) } : {}),
      replaced: String(o.replaced ?? ""),
      verdict: String(o.verdict ?? ""),
      log,
      inputTokens: Number(o.inputTokens) || 0,
      outputTokens: Number(o.outputTokens) || 0,
      costUsd: Number(o.costUsd) || 0,
    });
  }

  async gate(req: AcceptanceRequest): Promise<Result<AcceptanceGateResult, AdapterError>> {
    const r = await this.run("gate", req, {}, [], GATE_TIMEOUT_MS);
    if (!r.ok) return r;
    const { outcome: o, log } = r.value;
    const status = String(o.status);
    if (!GATED.has(status)) return unexpected(status);
    return ok({
      status: status as AcceptanceGateResult["status"],
      detail: String(o.detail ?? ""),
      log,
    });
  }

  async runLocked(
    root: string,
    lockPath: string,
    timeoutMs: number,
    also: readonly string[] = [],
  ): Promise<Result<LockedTestsResult, AdapterError>> {
    const bun = this.env.SW_BUN || "bun";
    const cli = this.env.SW_TS_CLI || join(this.libDir, "..", "..", "src", "cli.ts");
    const perFile = String(Math.max(30, Math.ceil(timeoutMs / 1000)));
    const r = await runOrFail(this.runner, {
      argv: [
        bun,
        cli,
        "acceptance",
        "verify-green",
        "--lock",
        lockPath,
        "--root",
        root,
        "--timeout",
        perFile,
        ...(also.length > 0 ? ["--also", JSON.stringify(also)] : []),
      ],
      cwd: root,
      env: { ...this.env, NO_COLOR: "1" },
      stdin: "",
      timeoutMs: timeoutMs * 4,
    });
    if (r.timedOut) return err({ kind: "transient", message: "the locked tests timed out" });
    if (r.exitCode === 0 || r.exitCode === 1) {
      return ok({ passed: r.exitCode === 0, output: r.stdout.trim() });
    }
    const why = (r.stderr.trim() || r.stdout.trim()).slice(-500);
    return err({ kind: "failed", message: `acceptance verify-green exited ${r.exitCode}: ${why}` });
  }

  sameProgram(file: string, one: string, other: string): boolean {
    const loader = /\.[cm]?([jt]sx?)$/.exec(file)?.[1] as "ts" | "tsx" | "js" | "jsx" | undefined;
    if (!loader) return false;
    try {
      const strip = new Bun.Transpiler({ loader });
      return strip.transformSync(one) === strip.transformSync(other);
    } catch {
      return false; // a wrong version may not even parse
    }
  }

  private async run(
    sub: "prepare" | "gate",
    req: AcceptanceRequest,
    extra: Readonly<Record<string, string>>,
    args: readonly string[],
    timeoutMs: number,
  ): Promise<Result<{ outcome: Record<string, unknown>; log: string }, AdapterError>> {
    const script = join(this.libDir, "acceptance-exec.sh");
    if (!existsSync(script)) return err({ kind: "not_found", message: `${script} not found` });
    const tmp = mkdtempSync(join(tmpdir(), "sw-acceptance-run-"));
    const result = join(tmp, "result.json");
    try {
      const r = await runOrFail(this.runner, {
        argv: ["bash", script, sub, "--root", req.repoRoot, "--result", result, ...args],
        cwd: req.repoRoot,
        env: {
          ...this.env,
          ...extra,
          SW_ACCEPTANCE: req.mode,
          ISSUE_NUMBER: req.issueNumber,
          NO_COLOR: "1",
        },
        stdin: "",
        timeoutMs,
      });
      if (r.timedOut) return err({ kind: "transient", message: `acceptance ${sub} timed out` });
      if (r.exitCode !== 0) {
        const why = (r.stderr.trim() || r.stdout.trim()).slice(-2000);
        return err({ kind: "failed", message: why || `acceptance ${sub} exited ${r.exitCode}` });
      }
      const outcome = JSON.parse(readFileSync(result, "utf8")) as Record<string, unknown>;
      return ok({ outcome, log: r.stdout.trim() });
    } catch (cause) {
      return err({ kind: "failed", message: `acceptance ${sub}: ${String(cause)}` });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
}

const unexpected = (status: string): Result<never, AdapterError> =>
  err({ kind: "failed", message: `acceptance tests reported an unknown status: ${status}` });

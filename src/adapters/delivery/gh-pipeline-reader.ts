import { z } from "zod";
import type { PipelineGithubReader, PipelineIssue } from "../../contexts/delivery";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { classifyGhError } from "../github/gh-json";
import { runOrFail } from "../process/run-or-fail";
import { definedEnv } from "./git-loop-ops";

const GhIssueSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string().nullable().optional(),
  labels: z.array(z.object({ name: z.string() })).optional(),
  milestone: z.object({ title: z.string() }).nullable().optional(),
  state: z.string().optional(),
});

/** Read-only GitHub adapter for pipeline intake (`gh auth status`, `gh issue view`). */
export class GhPipelineReader implements PipelineGithubReader {
  private readonly env: Readonly<Record<string, string>>;

  constructor(
    private readonly runner: ProcessRunner,
    env: Readonly<Record<string, string | undefined>>,
  ) {
    this.env = definedEnv(env);
  }

  async isAvailable(): Promise<boolean> {
    const r = await runOrFail(this.runner, {
      argv: ["gh", "auth", "status"],
      env: this.env,
      timeoutMs: 15_000,
    });
    return r.exitCode === 0 && !r.timedOut;
  }

  async getIssue(issueNumber: number): Promise<Result<PipelineIssue, AdapterError>> {
    const r = await runOrFail(this.runner, {
      argv: [
        "gh",
        "issue",
        "view",
        String(issueNumber),
        "--json",
        "number,title,body,labels,milestone,state",
      ],
      env: this.env,
      timeoutMs: 30_000,
    });
    if (r.exitCode !== 0 || r.timedOut) return err(classifyGhError(r));
    try {
      const parsed = GhIssueSchema.parse(JSON.parse(r.stdout));
      return ok({
        number: parsed.number,
        title: parsed.title,
        body: parsed.body ?? "",
        labels: (parsed.labels ?? []).map((l) => l.name),
        milestone: parsed.milestone?.title,
        ...(parsed.state
          ? { state: parsed.state.toUpperCase() === "OPEN" ? "open" : "closed" }
          : {}),
      });
    } catch (cause) {
      return err({ kind: "failed", message: `unexpected gh issue output: ${String(cause)}` });
    }
  }
}

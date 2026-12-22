/** F5/F10-compliant GitHub + Durability adapter for `shipwright triage`. */

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { DaemonGithubWriter } from "../../contexts/integrations";
import type { TriageIssue, TriagePort, TriageTeamRecommendation } from "../../contexts/planning";
import {
  type Durability,
  type DurabilityError,
  idempotencyKey,
} from "../../shared/kernel/durability";
import { byCodeUnit } from "../../shared/kernel/order";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { type Err, err, ok, type Result } from "../../shared/kernel/result";
import { withStateLease } from "../state/state-lease";

const TRIAGE_EVENTS_RUN = "planning:triage:events";

function parseLabels(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => (typeof item === "string" ? item : (item as { name?: string })?.name))
    .filter((v): v is string => typeof v === "string" && v.length > 0);
}

function parseIssuePayload(issue: string, raw: string): Result<TriageIssue, AdapterError> {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj.title !== "string") {
      return err({ kind: "failed", message: `Failed to fetch issue ${issue}` });
    }
    return ok({
      number: String(obj.number ?? issue),
      title: obj.title,
      body: typeof obj.body === "string" ? obj.body : "",
      labels: parseLabels(obj.labels),
    });
  } catch {
    return err({ kind: "failed", message: `Invalid JSON for issue ${issue}` });
  }
}

function parseRecruitJson(raw: string): TriageTeamRecommendation | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!Array.isArray(obj.team)) return null;
    const agents = typeof obj.agents === "number" ? obj.agents : 2;
    const model = typeof obj.model === "string" && obj.model ? obj.model : "sonnet";
    let template = typeof obj.template === "string" ? obj.template : "";
    let maxIterations = typeof obj.max_iterations === "number" ? obj.max_iterations : 0;
    if (!template) {
      if (agents >= 4) {
        template = "full";
        maxIterations ||= 15;
      } else if (agents >= 3) {
        template = "standard";
        maxIterations ||= 8;
      } else if (agents <= 1) {
        template = "fast";
        maxIterations ||= 2;
      } else {
        template = "standard";
        maxIterations ||= 5;
      }
    }
    return {
      pipeline_template: template,
      model,
      max_iterations: maxIterations || 5,
      agents,
      source: "recruit",
    };
  } catch {
    return null;
  }
}

function hasBinary(name: string, pathEnv: string | undefined): boolean {
  const dirs = (pathEnv ?? "").split(":").filter(Boolean);
  return dirs.some((d) => existsSync(join(d, name)));
}

function kindFor(appended: Err<DurabilityError>) {
  if (appended.error.kind === "transient") return "transient";
  return "failed";
}

function argvFor(legacyPath: string, issueTitle: string, swPath: string) {
  if (existsSync(legacyPath)) return ["bash", legacyPath, "team", "--json", issueTitle];
  if (existsSync(swPath)) return ["bash", swPath, "recruit", "team", "--json", issueTitle];
  return null;
}

export class GhTriagePort implements TriagePort {
  constructor(
    private readonly runner: ProcessRunner,
    private readonly writer: DaemonGithubWriter,
    private readonly durability: Durability,
    private readonly env: Readonly<Record<string, string | undefined>>,
  ) {}

  unavailableReason(): string | null {
    const noGh = this.env.NO_GITHUB;
    if (noGh === "1" || noGh === "true") return "GitHub access disabled (NO_GITHUB=1)";
    if (!hasBinary("gh", this.env.PATH)) return "gh CLI not found. Install: https://cli.github.com";
    return null;
  }

  async viewIssue(issue: string): Promise<Result<TriageIssue, AdapterError>> {
    const res = await this.runner.run({
      argv: ["gh", "issue", "view", issue, "--json", "title,body,labels"],
      timeoutMs: 15_000,
    });
    if (res.exitCode !== 0 || !res.stdout.trim()) {
      return err({ kind: "failed", message: `Failed to fetch issue ${issue}` });
    }
    return parseIssuePayload(issue, res.stdout);
  }

  async listOpenIssues(
    limit: number,
    unlabeledOnly = false,
  ): Promise<Result<readonly TriageIssue[], AdapterError>> {
    const argv = [
      "gh",
      "issue",
      "list",
      "--state",
      "open",
      ...(unlabeledOnly ? ["--search", "no:label"] : []),
      "--json",
      "number,title,body,labels",
      "--limit",
      String(limit),
    ];
    const res = await this.runner.run({ argv, timeoutMs: 20_000 });
    if (res.exitCode !== 0) {
      return err({ kind: "failed", message: res.stderr.trim() || "gh issue list failed" });
    }
    try {
      const parsed = JSON.parse(res.stdout || "[]") as Array<Record<string, unknown>>;
      const items = parsed.map((o) => ({
        number: String(o.number ?? ""),
        title: typeof o.title === "string" ? o.title : "",
        body: typeof o.body === "string" ? o.body : "",
        labels: parseLabels(o.labels),
      }));
      return ok(items);
    } catch {
      return err({ kind: "failed", message: "Invalid JSON from gh issue list" });
    }
  }

  async addLabels(issue: string, labels: readonly string[]): Promise<Result<void, AdapterError>> {
    const issueNum = Number.parseInt(issue, 10);
    if (!Number.isInteger(issueNum) || issueNum <= 0) {
      return err({ kind: "failed", message: `Invalid issue number: ${issue}` });
    }
    return withStateLease(this.durability, `triage:label:${issueNum}`, async (fence) => {
      const key = idempotencyKey(
        "triage-label",
        String(issueNum),
        [...labels].sort(byCodeUnit).join(","),
      );
      const written = await this.writer.updateIssueLabels(fence, key, issueNum, { add: labels });
      return written.ok ? ok(undefined) : written;
    });
  }

  async tryRecruitTeam(issueTitle: string): Promise<TriageTeamRecommendation | null> {
    const scriptDir = this.env.SCRIPT_DIR;
    if (!scriptDir) return null;
    const legacyPath = join(scriptDir, "sw-recruit.sh");
    const swPath = join(scriptDir, "sw");
    const argv = argvFor(legacyPath, issueTitle, swPath);
    if (!argv) return null;
    const res = await this.runner.run({ argv, timeoutMs: 10_000 });
    if (res.exitCode !== 0 || !res.stdout.trim()) return null;
    return parseRecruitJson(res.stdout.trim());
  }

  async recordEvent(type: string, data: Readonly<Record<string, unknown>>): Promise<void> {
    await withStateLease(this.durability, TRIAGE_EVENTS_RUN, async (fence) => {
      const appended = await this.durability.journal.append(fence, {
        at: new Date().toISOString(),
        type,
        data,
      });
      return appended.ok
        ? ok(undefined)
        : err({
            kind: kindFor(appended),
            message: appended.error.message,
          });
    }).catch(() => {});
  }
}

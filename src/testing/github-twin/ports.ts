import { INCIDENT_LABEL, idempotencyMarker } from "../../adapters/github/gh-github-writer";
import type { StewardPorts, StewardReader, StewardWriter } from "../../contexts/delivery";
import type { GithubWriter, IncidentOutcome, IncidentReport } from "../../contexts/integrations";
import {
  type OpenIssues,
  PAUSE_LABEL,
  type PauseLabel,
  type PullRequests,
  type RunHistory,
  type RunRecord,
  type SafetyPorts,
} from "../../contexts/orchestration";
import type { ClosedPulls, HoldoutSource, PullFiles } from "../../contexts/quality";
import type { FenceToken, IdempotencyKey } from "../../shared/kernel/durability";
import type { AdapterError, Issue, IssueTracker } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { fixedCosts, MemoryPauseFlag } from "../fake-safety-ports";
import { createInMemoryDurability } from "../in-memory-durability";
import { isApproved, notFound, toRunOutcome } from "./ports-convert";
import {
  makeClosedPulls,
  makeHoldoutSource,
  makePullFiles,
  makeStewardReader,
  makeStewardWriter,
} from "./ports-steward";
import type { GithubTwinStore } from "./store";

/** Exposes every Shipwright GitHub port directly over a `GithubTwinStore`. */
export class GithubTwinPorts {
  constructor(private readonly store: GithubTwinStore) {}

  issueTracker(): IssueTracker {
    return {
      getIssue: async (num): Promise<Result<Issue, AdapterError>> => {
        const i = this.store.getIssue(num);
        if (!i) return notFound(`issue #${num}`);
        return ok({
          number: i.number,
          title: i.title,
          body: i.body,
          state: i.state,
          author: i.author,
          labels: i.labels,
        });
      },
    };
  }

  openIssues(): OpenIssues {
    return {
      open: async () =>
        ok(
          this.store
            .listIssues({ state: "open" })
            .map((i) => ({ number: i.number, title: i.title, labels: i.labels })),
        ),
      filed: async () => ok([]),
    };
  }

  pauseLabel(): PauseLabel {
    return {
      labelled: async () =>
        ok(this.store.listIssues({ state: "open", label: PAUSE_LABEL }).map((i) => i.number)),
    };
  }

  pullRequests(): PullRequests {
    return {
      open: async () =>
        ok(
          this.store.listPulls("open").map((p) => ({
            number: p.number,
            author: p.author,
            labels: p.labels,
            draft: p.draft,
            approved: isApproved(p),
          })),
        ),
    };
  }

  runHistory(workflow = "shipwright-pipeline.yml"): RunHistory {
    return {
      recentRuns: async (limit): Promise<Result<readonly RunRecord[], AdapterError>> => {
        if (!Number.isSafeInteger(limit) || limit < 1) {
          return err({ kind: "failed", message: `invalid limit: ${limit}` });
        }
        const rows = this.store.listWorkflowRuns(workflow, limit).map((r): RunRecord => {
          const startedAt = Date.parse(r.startedAt) || Date.parse(r.createdAt);
          if (r.status !== "completed")
            return { id: String(r.databaseId), startedAt, finished: null };
          return {
            id: String(r.databaseId),
            startedAt,
            finished: { at: Date.parse(r.updatedAt), outcome: toRunOutcome(r.conclusion) },
          };
        });
        return ok(rows);
      },
    };
  }

  githubWriter(): GithubWriter {
    return {
      ensureIncident: async (
        _fence: FenceToken,
        key: IdempotencyKey,
        report: IncidentReport,
      ): Promise<Result<IncidentOutcome, AdapterError>> => {
        const marker = idempotencyMarker(key);
        const me = this.store.login;
        const open = this.store.listIssues({ state: "open", label: INCIDENT_LABEL });
        const existing = open.find(
          (i) =>
            (i.author === me && i.body.includes(marker)) ||
            i.comments.some((c) => c.author === me && c.body.includes(marker)),
        );
        if (existing) return ok({ issue: existing.number, action: "unchanged" });
        const body = `${report.body}\n\n${marker}`;
        const [canonical] = open;
        if (!canonical) {
          const created = this.store.createIssue({
            title: report.title,
            body,
            labels: [INCIDENT_LABEL],
          });
          return ok({ issue: created.number, action: "created" });
        }
        this.store.commentOnIssue(canonical.number, { body });
        return ok({ issue: canonical.number, action: "commented" });
      },
    };
  }

  stewardReader(): StewardReader {
    return makeStewardReader(this.store);
  }

  stewardWriter(): StewardWriter {
    return makeStewardWriter(this.store);
  }

  closedPulls(): ClosedPulls {
    return makeClosedPulls(this.store);
  }

  pullFiles(): PullFiles {
    return makePullFiles(this.store);
  }

  holdoutSource(): HoldoutSource {
    return makeHoldoutSource(this.store);
  }

  safetyPorts(over: Partial<SafetyPorts> = {}): SafetyPorts {
    const now = over.now ?? (() => Date.parse(this.store.nowIso()));
    return {
      now,
      durability: createInMemoryDurability(now),
      runs: this.runHistory(),
      pauseFlag: new MemoryPauseFlag(),
      pauseLabel: this.pauseLabel(),
      github: this.githubWriter(),
      costs: fixedCosts(null),
      pulls: this.pullRequests(),
      issues: this.openIssues(),
      ...over,
    };
  }

  stewardPorts(patch = ""): StewardPorts {
    return {
      reader: this.stewardReader(),
      writer: this.stewardWriter(),
      change: { diff: async () => ok({ patch }) },
      queue: createInMemoryDurability(() => Date.parse(this.store.nowIso())).queue,
    };
  }
}

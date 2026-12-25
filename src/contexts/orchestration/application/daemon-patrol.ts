import { idempotencyKey } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { DaemonPorts } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import type { DaemonEvent } from "../domain/daemon-metrics";
import {
  deservesIssue,
  evaluateDoraDegradation,
  evaluateRecurringFailures,
  evaluateRetryExhaustion,
  evaluateUntestedScripts,
  type FiledFinding,
  type PatrolFinding,
  type PatrolSummary,
  patrolBuildLabels,
} from "../domain/daemon-patrol";
import { renderPatrolSummary } from "../domain/daemon-render";
import { loadDaemonConfig } from "./daemon-control";
import { appendDaemonEvent, DAEMON_EVENTS_STREAM, withDaemonLease } from "./daemon-journal";
import { checkIntake } from "./intake";

export interface PatrolRunResult {
  readonly summary: PatrolSummary;
  readonly output: string;
  /** Findings that should be an issue now and are not. */
  readonly problems: readonly string[];
}

async function collectPatrolFindings(
  ports: DaemonPorts,
  config: DaemonConfig,
  events: readonly DaemonEvent[],
): Promise<PatrolFinding[]> {
  const nowSec = Math.floor(ports.now() / 1000);
  const p = config.patrol;
  const labelsFor = (check: string) =>
    patrolBuildLabels(p.label, check, p.autoWatch, config.watchLabel);
  const findings: PatrolFinding[] = [];
  const recurring = await ports.obs.readRecurringFailures();
  findings.push(
    ...evaluateRecurringFailures(recurring, p.failuresThreshold, labelsFor("recurring-failure")),
  );
  if (p.doraEnabled) {
    const f = evaluateDoraDegradation(events, nowSec, labelsFor("dora-degradation"));
    if (f) findings.push(f);
  }
  if (p.untestedEnabled) {
    const scripts = await ports.obs.readScriptNames();
    const f = evaluateUntestedScripts(scripts, labelsFor("untested-scripts"));
    if (f) findings.push(f);
  }
  if (p.retryEnabled) {
    const f = evaluateRetryExhaustion(
      events,
      p.retryThreshold,
      nowSec,
      labelsFor("retry-exhaustion"),
    );
    if (f) findings.push(f);
  }
  return findings;
}

/** The last issue that a patrol filed about the same thing, or null. */
async function earlierIssue(
  ports: DaemonPorts,
  finding: PatrolFinding,
): Promise<
  Result<{ readonly issue: number; readonly now: FiledFinding | null } | null, AdapterError>
> {
  const journal = await ports.durability.journal.read(DAEMON_EVENTS_STREAM);
  if (!journal.ok) return err({ kind: "failed", message: journal.error.message });
  const recurring = finding.check === "recurring-failure";
  const filed = journal.value.findLast(
    ({ type, data }) =>
      type === "patrol.issue_created" &&
      data.check === finding.check &&
      (!recurring || data.about === finding.about || data.title === finding.title),
  )?.data;
  if (!filed) return ok(null);
  const issue = Number(filed.issue);
  const now = await ports.issues.issueNow(issue);
  if (!now.ok) return now;
  // Another repository's daemon may have filed it, and there the number means another issue.
  if (now.value.title !== filed.title) return ok({ issue, now: null });
  const closedAt = now.value.closedAt ? Date.parse(now.value.closedAt) / 1000 : null;
  return ok({ issue, now: { about: String(filed.about ?? finding.about), closedAt } });
}

async function fileFindingIssue(
  ports: DaemonPorts,
  finding: PatrolFinding,
  patrolLabel: string,
  nowIso: string,
): Promise<Result<boolean, AdapterError>> {
  const earlier = await earlierIssue(ports, finding);
  if (!earlier.ok) return earlier;
  if (!deservesIssue(finding, earlier.value?.now ?? null)) return ok(false);
  const intake = await checkIntake(ports.safety, finding.title, patrolLabel);
  if (!intake.ok) return intake;
  if (!intake.value.allowed) return ok(false);
  const after = earlier.value ? [`after-${earlier.value.issue}`] : [];
  const key = idempotencyKey("daemon-patrol", finding.check, finding.title, ...after);
  return withDaemonLease(ports, DAEMON_EVENTS_STREAM, "patrol", async (fence) => {
    const created = await ports.githubWriter.createPatrolIssue(fence, key, {
      title: finding.title,
      body: finding.body,
      labels: finding.labels,
    });
    if (!created.ok) return created;
    if (created.value.action === "created") {
      await ports.durability.journal.append(fence, {
        type: "patrol.issue_created",
        at: nowIso,
        data: {
          issue: created.value.issue,
          ...{ check: finding.check, title: finding.title, about: finding.about },
        },
      });
    }
    return ok(created.value.action === "created");
  });
}

/** `shipwright daemon patrol`: runs proactive checks, gates with `checkIntake`, files fenced issues. */
export async function runDaemonPatrol(
  ports: DaemonPorts,
  opts: { readonly configPath?: string; readonly dryRun: boolean; readonly noGithub: boolean },
): Promise<Result<PatrolRunResult, AdapterError>> {
  const loaded = await loadDaemonConfig(ports, opts.configPath);
  if (!loaded.ok) return loaded;
  const config = loaded.value.config;
  const history = await ports.obs.events();
  if (!history.ok) return history;
  const events = history.value;
  const findings = await collectPatrolFindings(ports, config, events);
  const nowIso = new Date(ports.now()).toISOString();

  let issuesCreated = 0;
  const problems: string[] = [];
  for (const f of findings) {
    await appendDaemonEvent(ports, "patrol.finding", nowIso, {
      check: f.check,
      title: f.title,
    });
    if (!opts.dryRun && !opts.noGithub && issuesCreated < config.patrol.maxIssues) {
      const filed = await fileFindingIssue(ports, f, config.patrol.label, nowIso);
      if (!filed.ok) problems.push(`Could not file "${f.title}": ${filed.error.message}`);
      else if (filed.value) issuesCreated += 1;
    }
  }
  await appendDaemonEvent(ports, "patrol.completed", nowIso, {
    findings: findings.length,
    issues_created: issuesCreated,
    dry_run: opts.dryRun,
  });
  const summary: PatrolSummary = { findings, issuesCreated, dryRun: opts.dryRun };
  return ok({ summary, output: renderPatrolSummary(summary), problems });
}

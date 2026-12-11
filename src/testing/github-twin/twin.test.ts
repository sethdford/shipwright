import { describe, expect, test } from "bun:test";
import { GhClosedPulls } from "../../adapters/github/gh-closed-pulls";
import { GhGithubWriter, INCIDENT_LABEL } from "../../adapters/github/gh-github-writer";
import { GhIssueTracker } from "../../adapters/github/gh-issue-tracker";
import { GhOpenIssues } from "../../adapters/github/gh-open-issues";
import { GhPauseLabel } from "../../adapters/github/gh-pause-label";
import { GhPullFiles } from "../../adapters/github/gh-pull-files";
import { GhPullRequests } from "../../adapters/github/gh-pull-requests";
import { GhRunHistory } from "../../adapters/github/gh-run-history";
import { GhStewardReader } from "../../adapters/github/gh-steward-reader";
import {
  DEFAULT_LIMITS,
  EMPTY_HISTORY,
  inspectPull,
  postReplies,
  rerunJobs,
} from "../../contexts/delivery";
import {
  checkBreaker,
  checkDispatchGates,
  checkIntake,
  PAUSE_LABEL,
} from "../../contexts/orchestration";
import { buildScorecard, mineHoldout } from "../../contexts/quality";
import { idempotencyKey } from "../../shared/kernel/durability";
import { ok } from "../../shared/kernel/result";
import { fixedCosts, MemoryPauseFlag } from "../fake-safety-ports";
import { createInMemoryDurability } from "../in-memory-durability";
import { GithubTwin } from "./index";

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const MERGE = "c".repeat(40);
const NOW = Date.parse("2026-10-16T12:00:00Z");

describe("GithubTwin store & direct ports", () => {
  test("manages issues, labels, comments and idempotent incidents", async () => {
    const twin = new GithubTwin({ now: () => NOW });
    const issue = twin.store.createIssue({
      title: "Fix flaky parser",
      body: "Repro details",
      labels: ["bug"],
    });
    expect(issue.number).toBe(1);
    twin.store.addIssueLabel(1, "ready");
    twin.store.commentOnIssue(1, { body: "Investigating", author: "alice" });

    const fetched = await twin.ports.issueTracker().getIssue(1);
    expect(fetched.ok && fetched.value.labels).toEqual(["bug", "ready"]);
    expect(twin.store.getIssue(1)?.comments).toHaveLength(1);

    const writer = twin.ports.githubWriter();
    const k1 = idempotencyKey("breaker", "trip-1");
    const first = await writer.ensureIncident(k1, { title: "Breaker tripped", body: "3 failures" });
    const dup = await writer.ensureIncident(k1, { title: "Breaker tripped", body: "3 failures" });
    const k2 = idempotencyKey("breaker", "trip-2");
    const second = await writer.ensureIncident(k2, {
      title: "Breaker tripped",
      body: "4 failures",
    });

    expect(first).toEqual(ok({ issue: 2, action: "created" }));
    expect(dup).toEqual(ok({ issue: 2, action: "unchanged" }));
    expect(second).toEqual(ok({ issue: 2, action: "commented" }));
    expect(twin.store.listIssues({ state: "open", label: INCIDENT_LABEL })).toHaveLength(1);
  });

  test("runs end-to-end PR steward inspect, reply and rerun offline", async () => {
    const twin = new GithubTwin({
      now: () => NOW,
      permissions: { reviewer: "write" },
    });
    const pr = twin.store.createPull({
      title: "feat: add parser",
      headSha: HEAD,
      baseSha: BASE,
      headRef: "feat/parser",
    });
    const failingJob = twin.store.addCheckRun({
      name: "test",
      headSha: HEAD,
      status: "completed",
      conclusion: "failure",
      log: "error: expected 2 to equal 3",
    });
    const infraJob = twin.store.addCheckRun({
      name: "lint",
      headSha: HEAD,
      status: "completed",
      conclusion: "timed_out",
      log: "exceeded the maximum execution time",
    });
    const inline = twin.store.addInlineComment(pr.number, {
      author: "reviewer",
      association: "MEMBER",
      path: "src/parser.ts",
      line: 14,
      body: "Please handle empty input here.",
    });
    expect(inline).toBeDefined();

    const ports = twin.ports.stewardPorts("diff --git a/src/parser.ts b/src/parser.ts");
    const report = await inspectPull(ports, {
      pr: pr.number,
      history: EMPTY_HISTORY,
      limits: DEFAULT_LIMITS,
      bots: new Set(["claude[bot]"]),
    });
    expect(report.ok).toBe(true);
    if (!report.ok) return;
    expect(report.value.decision.action).toBe("fix");
    expect(report.value.failures.map((f) => `${f.name}:${f.kind}`)).toEqual([
      "lint:infra",
      "test:code",
    ]);
    expect(report.value.comments).toHaveLength(1);

    expect(inline).toBeDefined();
    if (!inline) return;
    const repliesText = JSON.stringify({
      replies: [{ id: inline.id, status: "fixed", note: "Added empty-input guard." }],
    });
    const replied = await postReplies(ports, {
      pr: pr.number,
      sha: HEAD,
      offered: report.value.comments,
      repliesText,
      changed: true,
    });
    expect(replied.ok && replied.value.replied).toEqual([inline.id]);
    expect(twin.store.getPull(pr.number)?.inlineComments).toHaveLength(2);

    const rerun = await rerunJobs(ports, pr.number, [infraJob.id]);
    expect(rerun).toEqual(ok([infraJob.id]));
    expect(twin.store.getCheckRun(infraJob.id)?.status).toBe("queued");
    expect(twin.store.getCheckRun(failingJob.id)?.status).toBe("completed");
  });

  test("runs end-to-end orchestration dispatch gates and breaker against twin", async () => {
    const twin = new GithubTwin({ now: () => NOW });
    twin.store.createIssue({ title: "Work item", labels: ["shipwright"] });
    const open = await checkDispatchGates(twin.ports.safetyPorts(), { github: true, retry: 0 });
    expect(open.allowed).toBe(true);

    // Pause via GitHub label closes pause gate immediately.
    twin.store.createIssue({ title: "Pause", labels: [PAUSE_LABEL] });
    const paused = await checkDispatchGates(twin.ports.safetyPorts(), { github: true, retry: 0 });
    expect(paused.allowed).toBe(false);
    expect(paused.results[0]?.gate).toBe("pause");

    // Breaker trips after 5 consecutive failures and files one canonical incident.
    const twin2 = new GithubTwin({ now: () => NOW });
    for (let i = 0; i < 5; i++) {
      const ts = new Date(NOW - (5 - i) * 60_000).toISOString();
      twin2.store.addWorkflowRun({
        status: "completed",
        conclusion: "failure",
        createdAt: ts,
        startedAt: ts,
        updatedAt: ts,
      });
    }
    const breaker = await checkBreaker(twin2.ports.safetyPorts());
    expect(breaker.ok && breaker.value.allowed).toBe(false);
    expect(twin2.store.listIssues({ state: "open", label: INCIDENT_LABEL })).toHaveLength(1);

    const intake = await checkIntake(twin.ports.safetyPorts(), "Brand new feature", "shipwright");
    expect(intake.ok && intake.value.allowed).toBe(true);
  });

  test("feeds ClosedPulls, PullFiles and HoldoutSource offline", async () => {
    const twin = new GithubTwin({ now: () => NOW });
    const issue = twin.store.createIssue({
      title: "Fix off-by-one",
      body: "Loop skips last element",
    });
    const pr = twin.store.createPull({
      title: "fix: off-by-one",
      body: `Fixes #${issue.number}`,
      author: "alice",
      headSha: HEAD,
      baseSha: BASE,
      headRef: `ci/issue-${issue.number}`,
      files: [
        { filename: "src/loop.ts", additions: 2, deletions: 1 },
        { filename: "src/loop.test.ts", additions: 10, deletions: 0 },
      ],
      commits: [
        {
          sha: HEAD,
          committedDate: new Date(NOW - 10_000).toISOString(),
          authors: [{ login: "alice" }],
        },
      ],
    });
    twin.store.mergePull(pr.number, MERGE, new Date(NOW - 5_000).toISOString());
    twin.store.setDiff(
      BASE,
      MERGE,
      [
        "diff --git a/src/loop.ts b/src/loop.ts",
        "--- a/src/loop.ts",
        "+++ b/src/loop.ts",
        "@@ -1 +1 @@",
        "-a",
        "+b",
        "diff --git a/src/loop.test.ts b/src/loop.test.ts",
        "--- a/src/loop.test.ts",
        "+++ b/src/loop.test.ts",
        "@@ -1 +1 @@",
        "-x",
        "+y",
      ].join("\n"),
    );

    const sc = await buildScorecard(
      { now: () => NOW, pulls: twin.ports.closedPulls(), spend: { between: async () => ok(1.5) } },
      { windowDays: 7 },
    );
    expect(sc.ok && sc.value.card.merged).toBe(1);

    const files = await twin.ports.pullFiles().files(pr.number);
    expect(files.ok && files.value).toHaveLength(2);

    const mined = await mineHoldout(
      { repo: "https://github.com/owner/repo", sinceMs: NOW - 86_400_000, maxPulls: 10, setup: [] },
      twin.ports.holdoutSource(),
    );
    expect(mined.ok && mined.value.tasks).toHaveLength(1);
    expect(mined.ok && mined.value.tasks[0]?.testPatch).toContain("src/loop.test.ts");
  });
});

describe("GithubTwin ghRunner drives real Gh* adapters offline", () => {
  test("real Gh* adapters execute full safety + steward + quality flows with zero network", async () => {
    const twin = new GithubTwin({
      now: () => NOW,
      permissions: { maintainer: "admin" },
    });
    const runner = twin.ghRunner();
    const issue = twin.store.createIssue({ title: "Track me", labels: ["shipwright"] });
    const pr = twin.store.createPull({
      title: "PR via ghRunner",
      headSha: HEAD,
      baseSha: BASE,
      headRef: "feat/twin",
      files: [{ filename: "src/a.ts", additions: 5, deletions: 1 }],
      commits: [
        { sha: HEAD, committedDate: new Date(NOW).toISOString(), authors: [{ login: "bot" }] },
      ],
    });
    twin.store.addInlineComment(pr.number, {
      author: "maintainer",
      association: "OWNER",
      path: "src/a.ts",
      line: 3,
      body: "Please rename this helper.",
    });
    twin.store.addCheckRun({
      name: "ci",
      headSha: HEAD,
      status: "completed",
      conclusion: "success",
    });
    twin.store.addWorkflowRun({
      status: "completed",
      conclusion: "success",
      createdAt: new Date(NOW - 60_000).toISOString(),
      startedAt: new Date(NOW - 60_000).toISOString(),
      updatedAt: new Date(NOW - 30_000).toISOString(),
    });

    const gotIssue = await new GhIssueTracker(runner).getIssue(issue.number);
    expect(gotIssue.ok && gotIssue.value.title).toBe("Track me");

    const realSafety = {
      now: () => NOW,
      runs: new GhRunHistory(runner),
      pauseFlag: new MemoryPauseFlag(),
      pauseLabel: new GhPauseLabel(runner),
      github: new GhGithubWriter(runner),
      costs: fixedCosts(null),
      pulls: new GhPullRequests(runner),
      issues: new GhOpenIssues(runner),
    };
    const gate = await checkDispatchGates(realSafety, { github: true, retry: 0 });
    expect(gate.allowed).toBe(true);

    const writer = new GhGithubWriter(runner);
    const inc = await writer.ensureIncident(idempotencyKey("k1"), {
      title: "Incident",
      body: "Details",
    });
    expect(inc).toEqual(ok({ issue: 3, action: "created" }));
    const incDup = await writer.ensureIncident(idempotencyKey("k1"), {
      title: "Incident",
      body: "Details",
    });
    expect(incDup).toEqual(ok({ issue: 3, action: "unchanged" }));

    const stewardPorts = {
      reader: new GhStewardReader(runner),
      writer,
      change: { diff: async () => ok({ patch: "" }) },
      queue: createInMemoryDurability(() => NOW).queue,
    };
    const report = await inspectPull(stewardPorts, {
      pr: pr.number,
      history: EMPTY_HISTORY,
      limits: DEFAULT_LIMITS,
      bots: new Set(),
    });
    expect(report.ok && report.value.decision.action).toBe("fix");
    expect(report.ok && report.value.comments).toHaveLength(1);

    const files = await new GhPullFiles(runner).files(pr.number);
    expect(files.ok && files.value[0]?.path).toBe("src/a.ts");

    twin.store.mergePull(pr.number, MERGE, new Date(NOW).toISOString());
    const closed = await new GhClosedPulls(runner).closedSince(NOW - 10_000);
    expect(closed.ok && closed.value.pulls).toHaveLength(1);
  });

  test("fails loudly on unsupported gh commands instead of returning empty success", async () => {
    const twin = new GithubTwin();
    const res = await twin.ghRunner().run({ argv: ["gh", "gist", "list"] });
    expect(res.exitCode).not.toBe(0);
    expect(res.stderr).toContain("unsupported gh command");
  });

  test("supports gh auth status and GhGithubWriter issue edit, pr create, pr list --draft, and pr close", async () => {
    const twin = new GithubTwin({ repo: "sethdford/shipwright", now: () => NOW });
    const runner = twin.ghRunner();
    const auth = await runner.run({ argv: ["gh", "auth", "status"] });
    expect(auth.exitCode).toBe(0);

    const durability = createInMemoryDurability(() => NOW);
    await durability.queue.enqueue({ pool: "twin", runId: "r1", dedupeKey: "r1", payload: {} });
    const claimed = await durability.queue.claim("twin", "w1", 60_000);
    expect(claimed.ok && claimed.value !== null).toBe(true);
    if (!claimed.ok || !claimed.value) return;
    const { fence } = claimed.value;
    const writer = new GhGithubWriter(runner, durability.sideEffects);

    const issue = twin.store.createIssue({ title: "Label me", labels: ["shipwright"] });
    const edited = await writer.updateIssueLabels(
      fence,
      idempotencyKey("twin", "edit", String(issue.number)),
      issue.number,
      { add: ["in-progress"], remove: ["shipwright"] },
    );
    expect(edited).toEqual(ok("done"));
    expect(twin.store.getIssue(issue.number)?.labels).toEqual(["in-progress"]);

    const created = await writer.createPullRequest(
      fence,
      idempotencyKey("twin", "pr", "feat/twin-pr"),
      {
        title: "Twin feature",
        body: "Automated PR",
        base: "main",
        head: "feat/twin-pr",
        labels: ["feature"],
        reviewers: [],
      },
    );
    expect(created.ok && created.value.url).toBe("https://github.com/sethdford/shipwright/pull/2");

    const draft = twin.store.createPull({
      title: "Draft feature",
      headRef: "feat/draft",
      headSha: HEAD,
      baseSha: BASE,
      draft: true,
    });
    const drafts = await runner.run({ argv: ["gh", "pr", "list", "--state", "open", "--draft"] });
    expect(drafts.exitCode).toBe(0);
    expect(JSON.parse(drafts.stdout)).toHaveLength(1);
    expect(JSON.parse(drafts.stdout)[0]?.number).toBe(draft.number);

    const closed = await writer.closePullRequest(
      fence,
      idempotencyKey("twin", "close", String(draft.number)),
      draft.number,
      true,
    );
    expect(closed).toEqual(ok("done"));
    expect(twin.store.getPull(draft.number)?.state).toBe("closed");
  });
});

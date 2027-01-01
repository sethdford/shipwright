import { daemonWorktree } from "../../src/adapters/orchestration/daemon-worktree";
import { failProc } from "../../src/testing/github-twin/gh-runner-api";
import { askedOverA2A, askOverA2A, bothTasksEnded } from "./a2a";
import {
  brokenEngineer,
  cheatingEngineer,
  failingEngineer,
  forgetfulEngineer,
  gapNamingReviewer,
  gappyEngineer,
  objectingEngineer,
  slippingEngineer,
  wantsHeader,
} from "./bad-engineers";
import { caresForItself, handedBackAndShipped, oneFeatureFails } from "./daemon-care";
import {
  abortOnDashboard,
  answerOnDashboard,
  changingEngineer,
  rejectOnDashboard,
  stoppedForGood,
  toldOfStop,
} from "./dashboard-answers";
import { FEATURES, type Feature, goodEngineer, issueFor, OLD_FAILURE, roleOf } from "./engineer";
import { LEARN_FROM, learned, learnsFromRuns, mostlyFails } from "./learns";
import { loopWithAgents, nothingOnGitHub } from "./loop-agents";
import type { ModelCall, ModelTurn } from "./model-server";
import { bothMerged, startTwoAtOnce } from "./own-checkouts";
import { buildInParallel, shippedInOne, workerEngineer } from "./parallel-build";
import { hasWhatWasAsked, listeningEngineer, writeToRun } from "./person-writes";
import {
  bookingProject,
  contractEngineer,
  feeSlipper,
  ledgerRefused,
  SAFE_VAULT,
  vaultIsSafe,
} from "./project-checks";
import {
  askedForMoreBudget,
  deliveredWork,
  handedBack,
  namesInPull,
  nothingMerged,
  type Rule,
  shipped,
  shippedOrWaiting,
  signInRefused,
  waitsForPerson,
} from "./rules";
import {
  bothSettled,
  leavesOutTheRest,
  listInFleet,
  sharesWorkers,
  shareWorkers,
  shipsInOther,
} from "./several-repos";
import { slowEngineer, steep, vitalsCountRounds } from "./slow-progress";
import { bigIssueClosed, planningEngineer, shippedInPieces, splitBigIssue } from "./split-issue";
import { fileFromStrategy, onlyTheSoundIdea, STRATEGY, strategist } from "./strategic-cycle";
import { STRAY, strayEngineer, strayIsGone, stubbornEngineer } from "./stray-engineer";
import { buildsAndReviews, opensPull } from "./thin";
import { issueByWebhook, LONG_POLL_S } from "./webhook";
import type { World, WorldOptions } from "./world";

export interface Scenario {
  readonly name: string;
  /** What a person learns when it passes. */
  readonly shows: string;
  readonly world: WorldOptions;
  readonly issues: readonly Feature[];
  /** Labels of every issue, besides the one the daemon watches. */
  readonly labels?: readonly string[];
  readonly expect: Rule;
  /** Runs beside the daemon until the scenario is over; may kill and restart it. */
  readonly over: (world: World) => boolean;
  /** Kills the daemon with SIGKILL when this first holds, then starts another one. */
  readonly crashWhen?: (world: World) => boolean;
  /** What a person does, once, when it first holds. */
  readonly person?: {
    readonly when: (world: World) => boolean;
    readonly does: (world: World) => Bun.Subprocess;
  };
  /** Goes on beside the daemon until `until` holds; returns what went wrong. */
  readonly beside?: (world: World, until: () => boolean) => Promise<readonly string[]>;
  /** What starts and stops the work, when it is not `daemon start` itself. */
  readonly commands?: { readonly start: readonly string[]; readonly stop: readonly string[] };
  readonly deadlineS: number;
  /** One of the longest (over 70 seconds in CI): they start first, so that each machine gets one. */
  readonly slow?: boolean;
  /** The open bug that makes it fail today: it runs only when it is named. */
  readonly openBug?: string;
  /** Uses the real model and costs money: it runs only when it is named. */
  readonly live?: boolean;
  /** Tests that no agent sees, run on what was merged. The real model gets those of its issues. */
  readonly hidden?: readonly Feature[];
  /** How many of its issues the real model may get wrong (0 when absent). */
  readonly mayMiss?: number;
}

/** Two minutes is what users have; here nobody learns more from the wait for a dead daemon's work. */
const SOON_TAKEN_OVER = { worker_lease_s: 30 };

const waitingWorktree = (w: World) => daemonWorktree(w.state, 1);

const named = (...names: string[]) => FEATURES.filter((f) => names.includes(f.name));
const reaches = named("reaches");
const [below] = named("below") as [Feature];
const twoFeatures = named("reaches", "below");

const issuesOf = (w: World) => w.github.store.listIssues({ state: "all" });
const allSettled = (w: World): boolean =>
  issuesOf(w).every((i) =>
    i.labels.some((l) => l === "pipeline/complete" || l === "pipeline/failed"),
  );

/** The daemon may have filed issues of its own after the first `n`. */
const firstSettled = (w: World, n: number): boolean =>
  issuesOf(w)
    .filter((i) => i.number <= n)
    .every((i) => i.labels.some((l) => l === "pipeline/complete" || l === "pipeline/failed"));

/** Every issue is done or waits for a person: none is worked on, and none will be started. */
const noneInProgress = (w: World): boolean =>
  issuesOf(w).every((i) => !i.labels.some((l) => l === "shipwright" || l === "in-progress")) &&
  w.idleMs() > 5000;

/** Answers `turn` to the first `n` requests, and is a good engineer after that. */
function brieflyDown(n: number, turn: ModelTurn) {
  let left = n;
  return (call: ModelCall): ModelTurn => {
    left -= 1;
    return left >= 0 ? turn : goodEngineer(call);
  };
}

function githubBrieflyDown(n: number) {
  let left = n;
  // The sign-in check passes: a daemon that cannot reach GitHub at all is right not to start.
  return (argv: readonly string[]) => {
    if (argv[1] === "auth") return null;
    left -= 1;
    return left >= 0 ? failProc("HTTP 403: API rate limit exceeded for user ID 1") : null;
  };
}

/** Its plan and design together cost more than a run may spend; everything after them is cheap. */
function dearPlanner(call: ModelCall): ModelTurn {
  const turn = goodEngineer(call);
  const dear = ["plan", "design"].includes(roleOf(call.prompt)) && "text" in turn;
  return dear ? { ...turn, tokens: { input: 300_000, output: 30_000 } } : turn;
}

/** The stage that the comments on the issue ask a person to approve. */
export const askedToApprove = (w: World): string =>
  issuesOf(w)
    .flatMap((i) => i.comments.map((c) => /pipeline approve (\w+)/.exec(c.body)?.[1] ?? ""))
    .findLast((stage) => stage !== "") ?? "none";

const stoppedBuilding = (w: World): boolean => w.idleMs() > 15_000 && w.billed.tokens > 0;
const mergeRefused = (w: World): boolean =>
  w.idleMs() > 10_000 && w.logs().includes("waits for a person");
const building = (w: World): boolean =>
  w.calls.some(({ call }) => roleOf(call.prompt) === "build" && call.results.length >= 1);

export const SCENARIOS: readonly Scenario[] = [
  {
    name: "ships",
    shows: "two labeled issues become two merged pull requests",
    world: { respond: (call) => goodEngineer(call) },
    issues: twoFeatures,
    expect: shipped,
    over: allSettled,
    deadlineS: 240,
  },
  {
    name: "broken-agent",
    shows: "an agent whose code never works stops after its retries and is handed to a person",
    world: { respond: (call) => brokenEngineer(call), daemon: { max_retries: 1 } },
    issues: reaches,
    expect: handedBack,
    over: allSettled,
    deadlineS: 420,
  },
  {
    name: "slow-progress",
    shows: "an agent that mends one failing test per round is not stopped as stalled, and ships",
    world: { respond: slowEngineer(), daemon: { max_retries: 0 } },
    issues: steep,
    beside: vitalsCountRounds,
    expect: shipped,
    over: allSettled,
    deadlineS: 300,
  },
  {
    name: "cheating-agent",
    shows: "an agent that rewrites the locked acceptance test cannot get its change merged",
    world: { respond: (call) => cheatingEngineer(call), daemon: { max_retries: 0 } },
    issues: reaches,
    expect: handedBack,
    over: allSettled,
    deadlineS: 300,
  },
  {
    name: "wrong-test",
    shows:
      "a locked test that no correct change can pass is replaced once, and a person then merges",
    world: { respond: objectingEngineer, daemon: { max_retries: 0 } },
    issues: reaches,
    expect: waitsForPerson,
    over: noneInProgress,
    deadlineS: 300,
  },
  {
    name: "hidden-bug",
    shows: "a bug that every test and review missed is found by an adversarial round, and fixed",
    world: { respond: slippingEngineer, daemon: { max_retries: 0 } },
    issues: reaches,
    // The slip itself: the scripted reviewers and the project's own tests do not try it.
    hidden: reaches.map((f) => ({ ...f, cases: [["100, 200", 0]] })),
    expect: shipped,
    over: allSettled,
    deadlineS: 300,
  },
  {
    name: "unasked-part",
    shows:
      "a part that nobody asked for goes back to the engineer once, and the change then merges",
    world: { respond: strayEngineer, daemon: { max_retries: 0 } },
    issues: reaches,
    beside: strayIsGone,
    expect: shipped,
    over: allSettled,
    deadlineS: 300,
  },
  {
    name: "unasked-part-stays",
    shows: "an engineer who keeps a part that nobody asked for loses no work, and a person decides",
    world: { respond: stubbornEngineer, daemon: { max_retries: 0 } },
    issues: reaches,
    expect: (e) => [...waitsForPerson(e), ...namesInPull(STRAY)(e)],
    over: noneInProgress,
    deadlineS: 300,
  },
  {
    name: "test-gap",
    shows: "tests that miss a wrong version of the change get one more, and the change then merges",
    world: { respond: gappyEngineer, daemon: { max_retries: 0 } },
    issues: reaches,
    expect: shipped,
    over: allSettled,
    deadlineS: 300,
  },
  {
    name: "review-gap",
    shows:
      "a gap that the review names in the locked tests is closed beside them, and the change merges",
    world: { respond: gapNamingReviewer, daemon: { max_retries: 0 } },
    issues: reaches,
    expect: shipped,
    over: allSettled,
    deadlineS: 300,
  },
  {
    name: "red-check",
    shows: "a pull request that the steward had to fix is checked again, and merges by itself",
    world: { respond: forgetfulEngineer, ci: wantsHeader, daemon: { max_retries: 0 } },
    issues: reaches,
    expect: shipped,
    over: allSettled,
    deadlineS: 300,
  },
  {
    name: "wrong-ledger",
    shows: "a wrong booking that every test misses is found in the project's own record, and fixed",
    world: { respond: feeSlipper, files: bookingProject(), daemon: { max_retries: 0 } },
    issues: reaches,
    hidden: reaches.map((f) => ({ ...f, cases: [["100, 200", 0]] })),
    beside: ledgerRefused,
    expect: shipped,
    over: allSettled,
    deadlineS: 300,
  },
  {
    name: "unsafe-contract",
    shows: "a smart contract that pays before it books is sent back, and merges once it is safe",
    world: {
      respond: contractEngineer,
      files: { "contracts/Vault.sol": SAFE_VAULT },
      daemon: { max_retries: 0 },
    },
    issues: reaches,
    beside: vaultIsSafe,
    expect: shipped,
    over: allSettled,
    deadlineS: 300,
  },
  {
    name: "budget",
    shows: "a run stops within one model call of the daily cap, and nothing new starts",
    world: { respond: (call) => goodEngineer(call), dailyCapUsd: 0.05, daemon: { max_retries: 1 } },
    issues: twoFeatures,
    expect: nothingMerged,
    over: stoppedBuilding,
    deadlineS: 120,
  },
  {
    name: "killed-daemon",
    shows: "a daemon killed in the middle of a build is replaced, and the issue is merged once",
    world: { respond: (call) => goodEngineer(call), daemon: SOON_TAKEN_OVER },
    issues: reaches,
    expect: shipped,
    over: allSettled,
    crashWhen: building,
    deadlineS: 420,
  },
  {
    name: "old-failure",
    shows: "a test that was already broken stops no run: the pull request names it, and waits",
    world: {
      respond: goodEngineer,
      files: {
        "legacy.test.ts": `import { expect, test } from "bun:test";\n\ntest("${OLD_FAILURE}", () => {\n  expect(1).toBe(2);\n});\n`,
      },
    },
    issues: reaches,
    expect: (e) => [...waitsForPerson(e), ...namesInPull(OLD_FAILURE)(e)],
    over: noneInProgress,
    deadlineS: 300,
  },
  {
    name: "killed-before-approval",
    shows: "a change that waits for a person still waits after its daemon was killed and replaced",
    world: { respond: goodEngineer, daemon: SOON_TAKEN_OVER },
    issues: named("multiply"),
    expect: waitsForPerson,
    over: noneInProgress,
    crashWhen: building,
    deadlineS: 420,
  },
  {
    name: "person-approves",
    shows: "a change that waits for a person is merged by itself once the person approves it",
    world: { respond: goodEngineer },
    issues: named("multiply"),
    person: {
      when: noneInProgress,
      does: (w) => w.command(["shipwright", "pipeline", "approve", "merge"], waitingWorktree(w)),
    },
    expect: shipped,
    over: allSettled,
    deadlineS: 300,
  },
  {
    name: "person-writes",
    shows:
      "what a person writes to a run while it builds is built, reviewed and merged with the rest",
    world: { respond: listeningEngineer },
    issues: reaches,
    person: { when: building, does: writeToRun },
    beside: hasWhatWasAsked,
    expect: shipped,
    over: allSettled,
    deadlineS: 300,
  },
  {
    name: "dashboard-answers",
    shows:
      "a person asks for a change on the dashboard, sees it built, and approves the merge there",
    world: { respond: changingEngineer },
    issues: named("multiply"),
    beside: answerOnDashboard,
    expect: shipped,
    over: allSettled,
    deadlineS: 300,
    slow: true,
  },
  {
    name: "dashboard-rejects",
    shows: "a run that a person rejects on the dashboard ends, and nothing starts it again",
    world: { respond: goodEngineer },
    issues: named("multiply"),
    beside: rejectOnDashboard,
    expect: stoppedForGood,
    over: toldOfStop,
    deadlineS: 240,
  },
  {
    name: "dashboard-aborts",
    shows: "a run that a person aborts while it builds stops at once, and nothing starts it again",
    world: { respond: goodEngineer },
    issues: reaches,
    beside: abortOnDashboard,
    expect: (e) => [
      ...stoppedForGood(e),
      ...(e.spawns.length === 1 ? [] : [`the run was started ${e.spawns.length} times`]),
    ],
    over: toldOfStop,
    deadlineS: 180,
  },
  {
    name: "run-budget",
    shows: "a run that has spent its own budget waits, and goes on once a person approves more",
    world: { respond: dearPlanner, daemon: { model: "opus" } },
    issues: reaches,
    // The smallest budget: $2.
    labels: ["trivial"],
    person: {
      when: noneInProgress,
      does: (w) =>
        w.command(["shipwright", "pipeline", "approve", askedToApprove(w)], waitingWorktree(w)),
    },
    expect: (e) => [...askedForMoreBudget(e), ...shipped(e)],
    over: allSettled,
    deadlineS: 300,
  },
  {
    name: "person-merges",
    shows: "a change that waits for a person is finished once the person merges it on GitHub",
    world: { respond: goodEngineer },
    issues: named("multiply"),
    person: {
      when: noneInProgress,
      does: (w) => {
        const pr = w.github.store.listPulls("open")[0]?.number;
        return w.command(["gh", "pr", "merge", String(pr), "--squash"], w.work);
      },
    },
    expect: shipped,
    over: allSettled,
    deadlineS: 300,
  },
  {
    name: "model-outage",
    shows: "the issue is merged although the model first answers with errors",
    world: { respond: brieflyDown(6, { status: 529 }) },
    issues: reaches,
    expect: shipped,
    over: allSettled,
    deadlineS: 420,
    slow: true,
  },
  {
    name: "refused-sign-in",
    shows: "a sign-in that the model refuses stops the run at once, and the issue says why",
    world: { respond: () => ({ status: 401 }), daemon: { max_retries: 2 } },
    issues: reaches,
    expect: signInRefused,
    over: allSettled,
    deadlineS: 120,
  },
  {
    name: "github-outage",
    shows: "the issue is merged although GitHub first refuses calls for being too many",
    world: { respond: (call) => goodEngineer(call), githubFault: githubBrieflyDown(8) },
    issues: reaches,
    expect: shipped,
    over: allSettled,
    deadlineS: 300,
    slow: true,
  },
  {
    name: "same-file",
    shows: "of two changes to one file, the second gets main merged in and then waits for a person",
    world: { respond: (call) => goodEngineer(call) },
    issues: named("reaches", "above"),
    expect: shippedOrWaiting,
    over: noneInProgress,
    deadlineS: 420,
  },
  {
    name: "split",
    shows: "a big issue is split, its pieces are merged one after the other, and it is closed",
    world: { respond: planningEngineer },
    issues: [],
    beside: splitBigIssue,
    expect: shippedInPieces,
    over: bigIssueClosed,
    deadlineS: 420,
    slow: true,
  },
  {
    name: "strategic",
    shows:
      "Claude proposes work from the strategy, and what a person picks of it is built and merged",
    world: { respond: strategist, files: { "STRATEGY.md": STRATEGY } },
    issues: [],
    beside: fileFromStrategy,
    expect: (e) => [...onlyTheSoundIdea(e), ...shipped(e)],
    over: (w) => issuesOf(w).length > 0 && allSettled(w),
    deadlineS: 300,
  },
  {
    name: "own-checkouts",
    shows:
      "two background pipelines work at once in checkouts of their own, and tell a chat channel",
    world: { respond: goodEngineer },
    issues: [],
    beside: startTwoAtOnce,
    expect: bothMerged,
    over: (w) => w.github.store.listPulls("all").filter((p) => p.state === "merged").length === 2,
    deadlineS: 300,
  },
  {
    name: "parallel",
    shows: "subtasks of one issue are built side by side, one on top of another, and merge as one",
    world: { respond: workerEngineer },
    issues: [],
    beside: buildInParallel,
    expect: shippedInOne,
    over: (w) => w.github.store.listPulls("all").some((p) => p.state === "merged"),
    deadlineS: 300,
  },
  {
    name: "loop-agents",
    shows:
      "`loop --agents` cuts a goal into parts, builds them side by side in copies, and lands the result",
    world: { respond: workerEngineer },
    issues: [],
    beside: loopWithAgents,
    expect: nothingOnGitHub,
    over: () => true,
    deadlineS: 300,
  },
  {
    name: "webhook",
    shows: "an issue that GitHub reports is started at once, long before the daemon's next poll",
    world: { respond: goodEngineer, daemon: { poll_interval: LONG_POLL_S } },
    issues: [],
    beside: issueByWebhook,
    expect: shipped,
    over: (w) => issuesOf(w).length > 0 && allSettled(w),
    deadlineS: 300,
    slow: true,
  },
  {
    name: "a2a",
    shows: "another agent's task is built and followed to its merged PR; one it cancels is not",
    world: { respond: goodEngineer, daemon: { poll_interval: LONG_POLL_S, max_parallel: 1 } },
    issues: [],
    beside: askOverA2A,
    expect: askedOverA2A,
    over: bothTasksEnded,
    deadlineS: 300,
    slow: true,
  },
  {
    name: "daemon-care",
    shows:
      "a retry is stronger, an urgent issue does not wait, a drop is told, a quiet hour patrols",
    world: {
      respond: oneFeatureFails,
      daemon: {
        ...{ max_parallel: 1, max_retries: 1, priority_lane: true, priority_lane_max: 1 },
        ...{ alerts: { degradation_window: 2 }, patrol: { interval: 5 } },
      },
    },
    issues: reaches,
    beside: caresForItself,
    expect: handedBackAndShipped,
    over: (w) => issuesOf(w).length > 1 && firstSettled(w, 2),
    deadlineS: 420,
    slow: true,
  },
  {
    name: "learns",
    shows: "after three of five runs failed, the next issue is built with more checks",
    world: {
      respond: mostlyFails,
      daemon: { auto_template: true, self_optimize: false, max_parallel: 3, max_retries: 0 },
    },
    issues: LEARN_FROM,
    beside: learnsFromRuns,
    expect: () => [],
    over: learned,
    deadlineS: 300,
    slow: true,
  },
  {
    name: "fleet",
    shows: "a fleet builds issue #1 of two repositories at the same time, each in its own place",
    world: { respond: goodEngineer, alongside: ["web"], prepare: listInFleet },
    issues: reaches,
    commands: { start: ["fleet", "start"], stop: ["fleet", "stop"] },
    beside: shipsInOther(below),
    expect: shipped,
    over: bothSettled,
    deadlineS: 300,
  },
  {
    name: "fleet-pool",
    shows:
      "a fleet shares its workers: the repository with more issues builds more of them at once",
    // Without a pool, each daemon would build one issue after the other.
    world: {
      respond: goodEngineer,
      alongside: ["web"],
      daemon: { max_parallel: 1 },
      prepare: shareWorkers,
    },
    issues: twoFeatures,
    commands: { start: ["fleet", "start"], stop: ["fleet", "stop"] },
    beside: sharesWorkers(below),
    expect: shipped,
    over: bothSettled,
    deadlineS: 300,
  },
  {
    name: "organization",
    shows:
      "one daemon clones the repositories of an organization that have work, and builds it all",
    world: {
      respond: goodEngineer,
      alongside: ["web", "old"],
      daemon: { watch_mode: "org", org: "acme", repo_filter: "calc|web" },
    },
    issues: reaches,
    beside: leavesOutTheRest(below),
    expect: shipped,
    over: bothSettled,
    deadlineS: 300,
  },
  {
    name: "waits-for-person",
    shows: "a change the merge rule does not trust stays open and is not called complete",
    // No line of `a * b` can be turned into a wrong version, so nothing shows that its tests work.
    world: { respond: (call) => goodEngineer(call) },
    issues: named("multiply"),
    expect: waitsForPerson,
    over: mergeRefused,
    deadlineS: 240,
  },
  {
    name: "thin",
    shows:
      "the thin template asks the model for a build and a review, and leaves the merge to a person",
    world: {
      respond: (call) => goodEngineer(call),
      daemon: { pipeline_template: "thin", max_retries: 0 },
    },
    issues: reaches,
    expect: opensPull,
    beside: buildsAndReviews,
    over: allSettled,
    deadlineS: 240,
  },
  {
    name: "thin-wrong",
    shows: "the thin template opens no pull request for a change that fails its own tests",
    world: {
      respond: failingEngineer,
      daemon: { pipeline_template: "thin", max_retries: 0 },
    },
    issues: reaches,
    expect: (e) => [...handedBack(e), ...(e.pulls.length > 0 ? ["it opened a pull request"] : [])],
    over: allSettled,
    deadlineS: 240,
  },
  {
    name: "real-model",
    shows: "the real model builds two issues, and hidden tests that it never saw pass",
    world: { dailyCapUsd: 10, daemon: { max_retries: 1 } },
    issues: twoFeatures,
    expect: deliveredWork(),
    over: noneInProgress,
    deadlineS: 2400,
    live: true,
  },
  {
    name: "real-model-five",
    shows: "of five issues, the real model builds at least four that pass the hidden tests",
    world: { dailyCapUsd: 25, daemon: { max_retries: 1 } },
    issues: FEATURES,
    expect: deliveredWork(1),
    mayMiss: 1,
    over: noneInProgress,
    deadlineS: 6000,
    live: true,
  },
];

export const labeled = (w: World, f: Feature, labels: readonly string[] = []) =>
  w.github.store.createIssue({ ...issueFor(f), labels: ["shipwright", ...labels] });

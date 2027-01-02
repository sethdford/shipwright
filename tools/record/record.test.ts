import { describe, expect, test } from "bun:test";
import { classifyIssue, FRESH_LABEL, HARDER_LABEL } from "./classify";
import { allPages, collectIssues, type GitHubGet, parseRunEvents, patiently } from "./collect";
import { chooseNext, type FeedView, lastBlocked, onlyIssues, QUEUE_LABEL, withLabel } from "./feed";
import { readFlags } from "./flags";
import { buildRecord, FRESH_WORDS, interval, renderMarkdown } from "./summary";
import type { RawComment, RawIssue, RawPr, RawRun, RunEvent } from "./types";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 23, 12, minute)).toISOString();

function run(id: number, from: number, to: number, conclusion: string | null = "success"): RawRun {
  const status = conclusion === null ? "in_progress" : "completed";
  return { id, status, conclusion, createdAt: at(from), updatedAt: at(to) };
}

const started = (id: number, minute: number): RawComment => ({
  at: at(minute),
  body: `Pipeline Starting\n<!-- SHIPWRIGHT-RUN-ID: ${id} -->`,
});

const pr = (over: Partial<RawPr> = {}): RawPr => ({
  number: 90,
  state: "closed",
  mergedAt: at(50),
  mergeSha: "a".repeat(40),
  labels: [],
  commitAuthors: ["shipwright[bot]", "shipwright-pipeline"],
  botComments: [],
  ...over,
});

const issue = (over: Partial<RawIssue> = {}): RawIssue => ({
  number: 9,
  title: "Fix it",
  open: false,
  labels: [],
  piece: null,
  labelled: [],
  botComments: [started(1, 2)],
  runs: [run(1, 0, 51)],
  prs: [pr()],
  ...over,
});

const events = (...list: [string, RunEvent][]) => new Map(list);
const merged = events(["1", { outcome: "merged", cost_usd: 2.674 }]);

describe("one line of the record", () => {
  test("a run that merged its own PR merged alone", () => {
    const line = classifyIssue(issue(), merged);
    expect(line).toMatchObject({ outcome: "merged_alone", why: "", pr: 90, costUsd: 2.67 });
    expect(line?.runMinutes).toBe(51);
  });

  test("the run's own word is not enough: GitHub must show the merge inside the run", () => {
    const late = issue({ prs: [pr({ mergedAt: at(58) })] });
    expect(classifyIssue(late, merged)?.outcome).toBe("merged_by_person");
  });

  test("a merge inside a run that says it did not merge was a person's", () => {
    const waiting = events(["1", { outcome: "pr_open", failed_stage: "steward" }]);
    const line = classifyIssue(issue(), waiting);
    expect(line).toMatchObject({ outcome: "merged_by_person" });
    expect(line?.why).toStartWith("The run stopped at the steward stage (getting");
  });

  test("a commit by anyone else means the merge was helped", () => {
    const helped = issue({ prs: [pr({ commitAuthors: ["shipwright-pipeline", "Claude"] })] });
    expect(classifyIssue(helped, merged)?.outcome).toBe("merged_by_person");
  });

  test("runs from before the event log count when the merge stage said so", () => {
    const stage = { at: at(50), body: "<!-- SHIPWRIGHT-STAGE: merge:complete:9s -->" };
    const old = issue({ botComments: [started(1, 2), stage] });
    expect(classifyIssue(old, events())?.outcome).toBe("merged_alone");
    expect(classifyIssue(issue(), events())?.outcome).toBe("merged_by_person");
  });

  test("a restart by hand is help; an auto-retry is not", () => {
    const runs = [run(2, 0, 10, "failure"), run(1, 20, 51)];
    const retry = { at: at(19), body: "<!-- SHIPWRIGHT-RETRY: 1 -->" };
    const byHand = classifyIssue(issue({ runs }), merged);
    expect(byHand).toMatchObject({ outcome: "merged_after_restart", handRestarts: 1 });
    const auto = issue({ runs, botComments: [retry, started(1, 22)] });
    expect(classifyIssue(auto, merged)).toMatchObject({
      outcome: "merged_alone",
      handRestarts: 0,
      costUsd: null,
    });
  });

  test("the merge rule's reason is taken from the PR", () => {
    const body =
      "**Waiting for a person to merge.**\n```text\n- there is no mutation score: x\n```";
    const line = classifyIssue(
      issue({ prs: [pr({ state: "open", mergedAt: null, botComments: [{ at: at(40), body }] })] }),
      events(),
    );
    expect(line?.outcome).toBe("pr_open");
    expect(line?.why).toBe("The merge rule had no mutation score to go by");
  });

  test("a run on a closed issue is not a try, a declined one is", () => {
    expect(classifyIssue(issue({ botComments: [], prs: [] }), events())).toBeNull();
    const no = { at: at(1), body: "⚓ **Shipwright Triage — Issue Declined**" };
    expect(classifyIssue(issue({ botComments: [no], prs: [] }), events())?.outcome).toBe(
      "declined",
    );
  });

  test("a stop names its stage, a cancel or the account", () => {
    const result = { at: at(9), body: "<!-- SHIPWRIGHT-RESULT: 1:build:1 -->" };
    const stopped = (comments: RawComment[], conclusion: string, e = events()) =>
      classifyIssue(
        issue({ prs: [], botComments: comments, runs: [run(1, 0, 10, conclusion)] }),
        e,
      );
    expect(stopped([started(1, 2), result], "failure")?.why).toBe(
      "The run stopped at the build stage",
    );
    expect(stopped([started(1, 2)], "cancelled")?.why).toContain("cancelled");
    expect(stopped([], "failure")?.why).toContain("before an agent started");
    const spent = {
      at: at(8),
      body: "<!-- shipwright-idempotency-key: p:budget-wait:review:12 -->",
    };
    expect(stopped([started(1, 2), spent, result], "success")?.why).toContain("spent its budget");
    const blocked = events(["1", { outcome: "infra_blocked", failed_stage: "plan" }]);
    expect(stopped([started(1, 2)], "failure", blocked)?.why).toContain("model account");
  });

  test("a run that is still going has no result yet", () => {
    const going = issue({ runs: [run(1, 0, 5, null)], prs: [] });
    expect(classifyIssue(going, events())?.outcome).toBe("running");
  });

  test("the harder label counts only when it was there before the first run", () => {
    const labelled = (minute: number) => [{ label: HARDER_LABEL, at: at(minute) }];
    expect(classifyIssue(issue({ labelled: labelled(-1) }), merged)?.group).toBe("harder");
    expect(classifyIssue(issue({ labelled: labelled(5) }), merged)?.group).toBe("main");
  });

  test("the fresh set is fixed before the first run", () => {
    const labelled = (minute: number) => [{ label: FRESH_LABEL, at: at(minute) }];
    expect(classifyIssue(issue({ labelled: labelled(-1) }), merged)).toMatchObject({
      group: "main",
      fresh: true,
    });
    expect(classifyIssue(issue({ labelled: labelled(5) }), merged)?.fresh).toBe(false);
  });
});

describe("the whole record", () => {
  const line = (over: Partial<RawIssue>, e = merged) => {
    const made = classifyIssue(issue(over), e);
    if (!made) throw new Error("not a try");
    return made;
  };
  const lines = [
    line({}),
    line({
      number: 10,
      title: "a|b [x](http://evil) <b>",
      prs: [],
      runs: [run(1, 1, 9, "failure")],
    }),
    line({ number: 11, runs: [run(1, 2, 5, null)], prs: [] }),
    line({ number: 12, labelled: [{ label: HARDER_LABEL, at: at(-9) }] }),
  ];
  const record = buildRecord("o/r", "2026-11-26", Date.parse(at(59)), lines);

  test("running and harder issues stay out of the rate", () => {
    expect(record.all).toMatchObject({ tried: 2, mergedAlone: 1, stopped: 1, ratePercent: 50 });
    expect(record.harder.tried).toBe(1);
    expect(record.running).toBe(1);
    const later = buildRecord("o/r", "2026-11-26", Date.parse(at(0)) + 8 * 86_400_000, lines);
    expect(later.last7Days).toMatchObject({ tried: 0, ratePercent: null, intervalPercent: null });
    expect(later.last30Days.tried).toBe(2);
  });

  test("the fresh set has its own row and stays in the main rate", () => {
    const labelled = [{ label: FRESH_LABEL, at: at(-9) }];
    const more = [...lines, line({ number: 13, labelled })];
    const withFresh = buildRecord("o/r", "2026-11-26", Date.parse(at(59)), more);
    expect(withFresh.fresh).toMatchObject({ tried: 1, mergedAlone: 1 });
    expect(withFresh.all.tried).toBe(3);
    expect(renderMarkdown(withFresh)).toContain(`| ${FRESH_WORDS} | 1 | 1 |`);
    expect(renderMarkdown(record)).not.toContain(FRESH_WORDS);
  });

  test("the page says the count first and a title cannot add markup", () => {
    const page = renderMarkdown(record);
    expect(page).toContain(
      "Of 2 issues Shipwright tried in this repository since 2026-11-26, 1 merged",
    );
    expect(page).not.toContain("<b>");
    expect(page).not.toContain("a|b");
    expect(page).not.toContain("](http://evil)");
  });

  test("the interval is wide for few tries", () => {
    expect(interval(2, 19)).toEqual([3, 31]);
    expect(interval(0, 0)).toBeNull();
  });
});

describe("reading GitHub", () => {
  test("pages are read to the end, and a page that is not a list stops the record", async () => {
    const pages = [Array(100).fill(1), [2]];
    const get: GitHubGet = async (path) => pages[Number(/&page=(\d)/.exec(path)?.[1]) - 1];
    expect(await allPages(get, "x")).toHaveLength(101);
    expect(allPages(async () => ({ message: "rate limit" }), "x")).rejects.toThrow("no list");
  });

  test("a busy GitHub is asked again a few times, any other failure is final", async () => {
    const asks = (failures: number, message: string) => {
      const waits: number[] = [];
      let calls = 0;
      const get = patiently(
        async () => {
          calls += 1;
          if (calls <= failures) throw new Error(message);
          return "answer";
        },
        async (ms) => waits.push(ms),
      );
      return { get, waits };
    };
    const busy = "gh: Too many pull request commit reads are in progress (HTTP 429)";
    const once = asks(1, busy);
    expect(await once.get("x")).toBe("answer");
    expect(once.waits).toEqual([5_000]);
    const always = asks(9, busy);
    await expect(always.get("x")).rejects.toThrow("429");
    expect(always.waits).toHaveLength(3);
    const missing = asks(1, "gh: Not Found (HTTP 404)");
    await expect(missing.get("x")).rejects.toThrow("404");
    expect(missing.waits).toEqual([]);
  });

  test("only the bot's comments and the pipeline's own PRs are evidence", async () => {
    const bot = { login: "github-actions[bot]", type: "Bot" };
    const comment = (user: object, body: string) => ({ user, body, created_at: at(1) });
    const link = (number: number, full_name = "o/r") => ({
      event: "cross-referenced",
      source: { issue: { number, pull_request: {}, repository: { full_name } } },
    });
    const answers: Record<string, unknown> = {
      "actions/workflows/shipwright-pipeline.yml/runs": {
        workflow_runs: [
          { id: 1, display_title: "Shipwright Pipeline #9", status: "completed" },
          { id: 2, display_title: "Shipwright Pipeline #?", status: "completed" },
        ],
      },
      "issues/9": {
        title: "T",
        state: "closed",
        labels: [{ name: "split:piece" }],
        body: "Do it\n<!-- shipwright-piece: parent=8 index=2 of=3 -->",
      },
      "issues/8": { title: "Big", state: "open", labels: [{ name: "split:parent" }], body: null },
      "issues/8/comments": [],
      "issues/8/timeline": [],
      "issues/9/comments": [
        comment(bot, "real"),
        comment({ login: "github-actions[bot]", type: "User" }, "fake"),
        comment({ login: "eve", type: "User" }, "fake"),
      ],
      "issues/9/timeline": [
        link(20),
        link(20),
        link(21),
        link(22, "other/repo"),
        { event: "labeled", label: { name: "x" }, created_at: at(0) },
      ],
      "pulls/20": { state: "open", merged_at: null },
      "pulls/20/commits": [{ commit: { author: { name: "shipwright-pipeline" } } }],
      "issues/20/comments": [],
      "pulls/21": { state: "open", merged_at: null },
      "pulls/21/commits": [{ commit: { author: { name: "Seth" } } }],
      "issues/21/comments": [],
    };
    const get: GitHubGet = async (path) => {
      const key = path.replace("repos/o/r/", "").replace(/\?.*/, "");
      if (!(key in answers)) throw new Error(`unexpected read: ${path}`);
      return answers[key];
    };
    const issues = await collectIssues(get, "o/r", "2026-11-26");
    // #8 has no run of its own: it is read because #9 is a piece of it.
    expect(issues.map((i) => i.number)).toEqual([9, 8]);
    expect(issues[0]?.piece).toEqual({ parent: 8, index: 2, of: 3 });
    expect(issues[1]).toMatchObject({ open: true, piece: null, runs: [] });
    expect(issues[0]?.botComments.map((c) => c.body)).toEqual(["real"]);
    expect(issues[0]?.prs.map((p) => p.number)).toEqual([20]);
  });

  test("a broken event line is skipped", () => {
    const good = JSON.stringify({ type: "pipeline.completed", gh_run_id: "7", outcome: "merged" });
    const parsed = parseRunEvents(`{"gh_run_id"\n${good}\n{"type":"other"}\n`);
    expect([...parsed.keys()]).toEqual(["7"]);
  });

  test("a run that waits still says what it cost, until it ends", () => {
    const line = (type: string, cost_usd: number) =>
      JSON.stringify({ type, gh_run_id: "7", cost_usd });
    const waits = line("pipeline.waiting", 1);
    const ends = line("pipeline.completed", 2);
    expect(parseRunEvents(waits).get("7")?.cost_usd).toBe(1);
    expect(parseRunEvents(`${waits}\n${ends}`).get("7")?.cost_usd).toBe(2);
    expect(parseRunEvents(`${ends}\n${waits}`).get("7")?.cost_usd).toBe(2);
  });
});

describe("the queue", () => {
  const nowMs = Date.parse(at(0));
  const view: FeedView = {
    queued: [30, 12, 20],
    activeRuns: 0,
    waitingToStart: 0,
    lastBlockedMs: null,
    nowMs,
  };

  test("gives the oldest issue, one at a time", () => {
    expect(chooseNext(view).issue).toBe(12);
    expect(chooseNext({ ...view, queued: [] }).issue).toBeNull();
    expect(chooseNext({ ...view, activeRuns: 1 }).issue).toBeNull();
    expect(chooseNext({ ...view, waitingToStart: 1 }).issue).toBeNull();
  });

  test("a pull request with the label is not an issue that waits", () => {
    expect(onlyIssues([{ number: 1, pull_request: {} }, { number: 2 }])).toEqual([{ number: 2 }]);
  });

  test("can be held to one label", () => {
    const [a, b] = [{ labels: [{ name: QUEUE_LABEL }] }, { labels: [{ name: FRESH_LABEL }] }];
    expect(withLabel([a, b], FRESH_LABEL)).toEqual([b]);
    expect(withLabel([a, b])).toEqual([a, b]);
  });

  test("rests for a day after the model account stopped a run", () => {
    const hour = 3_600_000;
    expect(chooseNext({ ...view, lastBlockedMs: nowMs - 23 * hour }).issue).toBeNull();
    expect(chooseNext({ ...view, lastBlockedMs: nowMs - 25 * hour }).issue).toBe(12);
    const log = `{"outcome":"infra_blocked","ts_epoch":5}\n{"infra_blocked"\n{"outcome":"merged","ts_epoch":9}`;
    expect(lastBlocked(log)).toBe(5000);
    expect(lastBlocked("")).toBeNull();
  });
});

test("an unknown option is refused", () => {
  expect(readFlags(["--repo", "o/r"], ["repo"])).toEqual({ repo: "o/r" });
  expect(() => readFlags(["--rep", "o/r"], ["repo"])).toThrow("--rep");
  expect(() => readFlags(["--repo"], ["repo"])).toThrow();
});

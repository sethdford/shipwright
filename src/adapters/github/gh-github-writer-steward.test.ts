import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { type FenceToken, idempotencyKey, type SideEffects } from "../../shared/kernel/durability";
import { FakeProcessRunner, type ScriptedCall } from "../../testing/fake-process-runner";
import { createInMemoryDurability } from "../../testing/in-memory-durability";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { SqliteDurability } from "../durability/sqlite";
import { GhGithubWriter, idempotencyMarker, MAX_BODY_CHARS } from "./gh-github-writer";

const R = "repos/{owner}/{repo}";
const ME = "shipwright-bot";
const SHA = "1".repeat(40);
const key = idempotencyKey("steward", "pr7", "reply", "11", SHA);
const marker = idempotencyMarker(key);
const ok = (stdout = ""): ScriptedCall["result"] => ({ exitCode: 0, stdout, stderr: "" });
const whoami: ScriptedCall = { prefix: ["gh", "api", "user"], result: ok(`${ME}\n`) };
const listing = (path: string, rows: { login: string; body: string | null }[]): ScriptedCall => ({
  prefix: ["gh", "api", "-X", "GET", `${path}?per_page=100`],
  result: ok(rows.map((r) => JSON.stringify(r)).join("\n")),
});
/** Answers any `gh api -X ...` call not scripted before it (the writes; asserted via `posted`). */
const post = (result = ok("{}")): ScriptedCall => ({ prefix: ["gh", "api", "-X"], result });
const posts = (runner: FakeProcessRunner) => runner.calls.filter((c) => c.argv.includes("POST"));
const posted = (runner: FakeProcessRunner, i = 0) => posts(runner)[i]?.argv.join(" ");

let env: TestEnv | undefined;
afterEach(() => env?.cleanup());

async function liveWriter(runner: FakeProcessRunner) {
  let now = 1_000;
  const durability = createInMemoryDurability(() => now);
  await durability.queue.enqueue({ pool: "p", runId: "r1", dedupeKey: "k1", payload: {} });
  const lease = await durability.queue.claim("p", "w1", 5_000);
  if (!lease.ok || !lease.value) throw new Error("expected lease");
  return {
    writer: new GhGithubWriter(runner, durability.sideEffects, undefined, async () => {}),
    fence: lease.value.fence,
    durability,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

test("replyToReviewComment posts the body with its marker to the thread root", async () => {
  const runner = new FakeProcessRunner([whoami, listing(`${R}/pulls/7/comments`, []), post()]);
  const { writer, fence } = await liveWriter(runner);
  const r = await writer.replyToReviewComment(fence, key, 7, 10, "Fixed.");
  expect(r).toEqual({ ok: true, value: "done" });
  const [p] = posts(runner);
  expect(posted(runner)).toBe(`gh api -X POST ${R}/pulls/7/comments/10/replies --input -`);
  expect(JSON.parse(p?.stdin ?? "")).toEqual({ body: `Fixed.\n\n${marker}` });
});

test("a completed SideEffects key returns unchanged without touching GitHub", async () => {
  const runner = new FakeProcessRunner([whoami, listing(`${R}/pulls/7/comments`, []), post()]);
  const { writer, fence } = await liveWriter(runner);
  expect(await writer.replyToReviewComment(fence, key, 7, 10, "Fixed.")).toEqual({
    ok: true,
    value: "done",
  });
  const callsAfterFirst = runner.calls.length;
  expect(await writer.replyToReviewComment(fence, key, 7, 10, "Fixed.")).toEqual({
    ok: true,
    value: "unchanged",
  });
  expect(runner.calls.length).toBe(callsAfterFirst);
});

test("a marker already posted by me: unchanged, nothing posted", async () => {
  const runner = new FakeProcessRunner([
    whoami,
    listing(`${R}/pulls/7/comments`, [{ login: ME, body: `Fixed.\n\n${marker}` }]),
  ]);
  const { writer, fence } = await liveWriter(runner);
  const r = await writer.replyToReviewComment(fence, key, 7, 10, "Fixed.");
  expect(r).toEqual({ ok: true, value: "unchanged" });
  expect(posts(runner)).toEqual([]);
});

test("the same marker forged by someone else does not stop the post", async () => {
  const runner = new FakeProcessRunner([
    whoami,
    listing(`${R}/issues/7/comments`, [
      { login: "mallory", body: marker },
      { login: ME, body: null },
      { login: ME, body: idempotencyMarker(idempotencyKey("other")) },
    ]),
    post(),
  ]);
  const { writer, fence } = await liveWriter(runner);
  const r = await writer.commentOnPull(fence, key, 7, "Summary.");
  expect(r).toEqual({ ok: true, value: "done" });
  expect(posts(runner)).toHaveLength(1);
  expect(posted(runner)).toBe(`gh api -X POST ${R}/issues/7/comments --input -`);
});

test("the body is trimmed so the marker always survives", async () => {
  const runner = new FakeProcessRunner([whoami, listing(`${R}/issues/7/comments`, []), post()]);
  const { writer, fence } = await liveWriter(runner);
  await writer.commentOnPull(fence, key, 7, "x".repeat(MAX_BODY_CHARS + 500));
  const body = JSON.parse(posts(runner)[0]?.stdin ?? "").body as string;
  expect(body.endsWith(marker)).toBe(true);
  expect(body.length).toBe(MAX_BODY_CHARS + 2 + marker.length);
});

test("the body travels on stdin as JSON, never in argv", async () => {
  const evil = '"; gh repo delete --yes; echo "';
  const runner = new FakeProcessRunner([whoami, listing(`${R}/issues/7/comments`, []), post()]);
  const { writer, fence } = await liveWriter(runner);
  await writer.commentOnPull(fence, key, 7, evil);
  expect(runner.calls.some((c) => c.argv.some((a) => a.includes(evil)))).toBe(false);
});

test("failures while reconciling or posting are returned, not swallowed", async () => {
  const listFail = new FakeProcessRunner([
    whoami,
    { prefix: ["gh", "api", "-X", "GET"], result: { exitCode: 1, stdout: "", stderr: "HTTP 502" } },
  ]);
  const lf = await liveWriter(listFail);
  expect(await lf.writer.commentOnPull(lf.fence, key, 7, "x")).toMatchObject({
    ok: false,
    error: { kind: "transient" },
  });
  expect(posts(listFail)).toEqual([]);
  const postFail = new FakeProcessRunner([
    whoami,
    listing(`${R}/issues/7/comments`, []),
    post({ exitCode: 1, stdout: "", stderr: "HTTP 403" }),
  ]);
  const pf = await liveWriter(postFail);
  expect(await pf.writer.commentOnPull(pf.fence, key, 7, "x")).toMatchObject({
    error: { kind: "auth" },
  });
  const noLogin = new FakeProcessRunner([{ prefix: ["gh", "api", "user"], result: ok("") }]);
  const nl = await liveWriter(noLogin);
  expect((await nl.writer.commentOnPull(nl.fence, key, 7, "x")).ok).toBe(false);
});

test("the login is looked up once per writer", async () => {
  const runner = new FakeProcessRunner([whoami, listing(`${R}/issues/7/comments`, []), post()]);
  const { writer, fence } = await liveWriter(runner);
  await writer.commentOnPull(fence, key, 7, "a");
  await writer.commentOnPull(fence, idempotencyKey("b"), 7, "b");
  expect(runner.calls.filter((c) => c.argv[2] === "user")).toHaveLength(1);
});

test("rerunJob re-runs a completed job, leaves a running one alone, and deduplicates by key (#8811)", async () => {
  const status = (s: string): ScriptedCall => ({
    prefix: ["gh", "api", "-X", "GET", `${R}/actions/jobs/9`],
    result: ok(`${s}\n`),
  });
  const done = new FakeProcessRunner([status("completed"), post()]);
  const d = await liveWriter(done);
  expect(await d.writer.rerunJob(d.fence, key, 9)).toEqual({ ok: true, value: "done" });
  expect(posted(done)).toBe(`gh api -X POST ${R}/actions/jobs/9/rerun`);
  expect(await d.writer.rerunJob(d.fence, key, 9)).toEqual({ ok: true, value: "unchanged" });
  expect(posts(done)).toHaveLength(1);
  const running = new FakeProcessRunner([status("in_progress")]);
  const r = await liveWriter(running);
  expect(await r.writer.rerunJob(r.fence, key, 9)).toEqual({ ok: true, value: "unchanged" });
  expect(posts(running)).toEqual([]);
});

const git = ["git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-C", "/w"];
const lsRemote = (stdout: string, exitCode = 0): ScriptedCall => ({
  prefix: [...git, "ls-remote"],
  result: { exitCode, stdout, stderr: "" },
});

test("pushCommit fast-forwards with hooks off, never forces, and deduplicates by key (#8811)", async () => {
  const runner = new FakeProcessRunner([
    lsRemote(`${"0".repeat(40)}\trefs/heads/feat/x\n`),
    { prefix: [...git, "push"], result: ok() },
  ]);
  const { writer, fence } = await liveWriter(runner);
  const r = await writer.pushCommit(fence, key, "/w", "feat/x", SHA);
  expect(r).toEqual({ ok: true, value: "done" });
  expect(runner.calls[0]?.argv).toEqual([...git, "ls-remote", "origin", "refs/heads/feat/x"]);
  const push = runner.calls[1]?.argv ?? [];
  expect(push).toEqual([...git, "push", "--no-verify", "origin", `${SHA}:refs/heads/feat/x`]);
  expect(push.some((a) => /^(-f|--force.*|\+.*)$/.test(a) || a.startsWith("+"))).toBe(false);
  expect(await writer.pushCommit(fence, key, "/w", "feat/x", SHA)).toEqual({
    ok: true,
    value: "unchanged",
  });
  expect(runner.calls).toHaveLength(2);
});

test("pushCommit is unchanged when origin is already at the sha", async () => {
  const runner = new FakeProcessRunner([lsRemote(`${SHA}\trefs/heads/feat/x\n`)]);
  const { writer, fence } = await liveWriter(runner);
  expect(await writer.pushCommit(fence, key, "/w", "feat/x", SHA)).toEqual({
    ok: true,
    value: "unchanged",
  });
  expect(runner.calls).toHaveLength(1);
});

test("pushCommit still pushes when ls-remote fails, and reports a rejected push", async () => {
  const runner = new FakeProcessRunner([
    lsRemote("", 128),
    {
      prefix: [...git, "push"],
      result: { exitCode: 1, stdout: "", stderr: "! [rejected] (non-fast-forward)" },
    },
  ]);
  const { writer, fence } = await liveWriter(runner);
  const r = await writer.pushCommit(fence, key, "/w", "feat/x", SHA);
  expect(r).toMatchObject({ ok: false, error: { kind: "failed" } });
  expect(runner.calls).toHaveLength(2);
});

test("pushCommit refuses a bad branch or sha without running git", async () => {
  const bad: [string, string][] = [
    ["--force", SHA],
    ["-f", SHA],
    ["+main", SHA],
    ["a..b", SHA],
    ["feat x", SHA],
    ["", SHA],
    ["feat/x", "abc"],
    ["feat/x", `+${SHA.slice(1)}`],
    ["feat/x", "G".repeat(40)],
  ];
  for (const [branch, sha] of bad) {
    const runner = new FakeProcessRunner([{ prefix: ["git"], result: ok() }]);
    const { writer, fence } = await liveWriter(runner);
    const r = await writer.pushCommit(fence, key, "/w", branch, sha);
    expect(r.ok).toBe(false);
    expect(runner.calls).toEqual([]);
  }
});

test("stale or expired fence fails closed without invoking gh or git", async () => {
  const runner = new FakeProcessRunner([whoami, listing(`${R}/issues/7/comments`, []), post()]);
  const { writer, fence, advance } = await liveWriter(runner);
  advance(5_001);
  for (const call of [
    await writer.replyToReviewComment(fence, key, 7, 10, "x"),
    await writer.commentOnPull(fence, key, 7, "x"),
    await writer.rerunJob(fence, key, 9),
    await writer.pushCommit(fence, key, "/w", "feat/x", SHA),
  ]) {
    expect(call.ok).toBe(false);
    if (!call.ok) expect(call.error.message).toContain("stale_fence");
  }
  expect(runner.calls).toEqual([]);
});

test("fenced writes fail closed when constructed without a SideEffects ledger", async () => {
  const runner = new FakeProcessRunner([whoami, post()]);
  const writer = new GhGithubWriter(runner, undefined as unknown as SideEffects);
  const fakeFence: FenceToken = { workId: "w1", epoch: 1 };
  const r = await writer.commentOnPull(fakeFence, key, 7, "x");
  expect(r.ok).toBe(false);
  expect(!r.ok && r.error.message).toContain("SideEffects");
  expect(runner.calls).toEqual([]);
});

test("SQLite crash recovery: pending side effect reconciles under takeover fence without double-posting", async () => {
  env = createTestEnv();
  const dbPath = join(env.stateDir, "durability.db");
  let now = 1_000;
  let staleFence: FenceToken;
  {
    using db1 = SqliteDurability.open(dbPath, { now: () => now });
    await db1.queue.enqueue({ pool: "steward", runId: "r7", dedupeKey: "pr7", payload: {} });
    const lease = await db1.queue.claim("steward", "w1", 2_000);
    if (!lease.ok || !lease.value) throw new Error("expected lease");
    staleFence = lease.value.fence;
    // Simulate crash after beginning side effect & writing comment to GitHub, before finish()
    await db1.sideEffects.begin(staleFence, key);
  }
  now = 3_001;
  using db2 = SqliteDurability.open(dbPath, { now: () => now });
  const lease2 = await db2.queue.claim("steward", "w2", 2_000);
  if (!lease2.ok || !lease2.value) throw new Error("expected takeover");
  const runner = new FakeProcessRunner([
    whoami,
    listing(`${R}/issues/7/comments`, [{ login: ME, body: `Summary.\n\n${marker}` }]),
    post(),
  ]);
  const writer = new GhGithubWriter(runner, db2.sideEffects);
  // Stale holder cannot write
  expect((await writer.commentOnPull(staleFence, key, 7, "Summary.")).ok).toBe(false);
  expect(runner.calls).toEqual([]);
  // New holder reconciles against GitHub (finds marker -> unchanged, no POST) and marks side effect done
  expect(await writer.commentOnPull(lease2.value.fence, key, 7, "Summary.")).toEqual({
    ok: true,
    value: "unchanged",
  });
  expect(posts(runner)).toEqual([]);
  // Subsequent call hits the finished SideEffects record without touching GitHub again
  const callsBefore = runner.calls.length;
  expect(await writer.commentOnPull(lease2.value.fence, key, 7, "Summary.")).toEqual({
    ok: true,
    value: "unchanged",
  });
  expect(runner.calls.length).toBe(callsBefore);
});

test("mergePullRequestSquash merges only the commit it was given", async () => {
  const runner = new FakeProcessRunner([{ prefix: ["gh", "pr"], result: ok() }]);
  const { writer, fence } = await liveWriter(runner);
  const r = await writer.mergePullRequestSquash(fence, key, 7, SHA);
  expect(r.ok).toBe(true);
  expect(runner.calls.at(-1)?.argv.slice(-2)).toEqual(["--match-head-commit", SHA]);
});

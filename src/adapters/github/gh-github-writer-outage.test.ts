import { describe, expect, test } from "bun:test";
import { idempotencyKey } from "../../shared/kernel/durability";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { createInMemoryDurability } from "../../testing/in-memory-durability";
import { GhGithubWriter } from "./gh-github-writer";

const key = idempotencyKey("run", "write");
const PR = { title: "t", body: "b", base: "main", head: "feat/x", labels: [], reviewers: [] };
const URL = "https://github.com/o/r/pull/7";

/** `answer` says what `gh` prints; a string that starts with "HTTP" is an error. */
async function during(answer: (call: string, nth: number) => string) {
  const calls: string[] = [];
  const runner: ProcessRunner = {
    run: async ({ argv }) => {
      const call = argv.slice(0, 3).join(" ");
      calls.push(call);
      const said = answer(call, calls.filter((c) => c === call).length);
      const failed = said.startsWith("HTTP");
      const [stdout, stderr] = failed ? ["", said] : [said, ""];
      return { exitCode: failed ? 1 : 0, stdout, stderr, timedOut: false };
    },
  };
  const waits: number[] = [];
  let onWait = async () => {};
  const durability = createInMemoryDurability(Date.now);
  await durability.queue.enqueue({ pool: "p", runId: "r", dedupeKey: "k", payload: {} });
  const claimed = await durability.queue.claim("p", "w", 60_000);
  if (!claimed.ok || !claimed.value) throw new Error("expected a lease");
  const { fence } = claimed.value;
  const writer = new GhGithubWriter(runner, durability.sideEffects, undefined, async (ms) => {
    waits.push(ms);
    await onWait();
  });
  const loseLease = () => {
    onWait = async () => void (await durability.queue.complete(fence, "failed"));
  };
  return { writer, fence, calls, waits, loseLease };
}

describe("a write while GitHub is out of reach", () => {
  test("a pull request is opened once GitHub answers again", async () => {
    const { writer, fence, waits } = await during((call, nth) => {
      if (call !== "gh pr create") return "";
      return nth < 3 ? "HTTP 502: Bad Gateway" : URL;
    });
    const made = await writer.createPullRequest(fence, key, PR);
    expect(made).toEqual({ ok: true, value: { url: URL, action: "done" } });
    expect(waits).toEqual([1_000, 4_000]);
  });

  test("a pull request whose answer was lost is found, not opened twice", async () => {
    const { writer, fence, calls } = await during((call, nth) => {
      if (call === "gh pr create") return "HTTP 504";
      return nth === 1 ? "" : URL;
    });
    const made = await writer.createPullRequest(fence, key, PR);
    expect(made).toEqual({ ok: true, value: { url: URL, action: "unchanged" } });
    expect(calls.filter((c) => c === "gh pr create")).toHaveLength(1);
  });

  test("a merge whose answer was lost counts as merged", async () => {
    const { writer, fence, calls } = await during((call) =>
      call === "gh pr merge" ? "HTTP 502" : "MERGED\n",
    );
    expect(await writer.mergePullRequestSquash(fence, key, 7)).toEqual({ ok: true, value: "done" });
    expect(calls).toEqual(["gh pr merge", "gh pr view"]);
  });

  test("it gives up after three tries, and at once when GitHub said no", async () => {
    const down = await during(() => "HTTP 503");
    const failed = await down.writer.updateIssueLabels(down.fence, key, 1, { add: ["a"] });
    expect(failed).toMatchObject({ ok: false, error: { kind: "transient" } });
    expect(down.calls).toHaveLength(3);
    const refused = await during(() => "HTTP 403");
    await refused.writer.updateIssueLabels(refused.fence, key, 1, { add: ["a"] });
    expect(refused.calls).toHaveLength(1);
  });

  test("a comment on an issue is not repeated: it could appear twice", async () => {
    const { writer, fence, calls } = await during(() => "HTTP 502");
    await writer.commentOnIssue(fence, key, 1, "hi");
    expect(calls).toHaveLength(1);
  });

  test("a run that lost its lease in between writes nothing more", async () => {
    const { writer, fence, calls, loseLease } = await during(() => "HTTP 502");
    loseLease();
    const failed = await writer.closeIssue(fence, key, 1);
    expect(failed.ok).toBe(false);
    expect(calls).toHaveLength(1);
  });
});

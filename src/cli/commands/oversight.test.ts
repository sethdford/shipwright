import { expect, test } from "bun:test";
import type { OversightPort, OversightReviewRecord } from "../../contexts/quality";
import type { DecideRequest } from "../../shared/kernel/ports";
import { err, ok } from "../../shared/kernel/result";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { oversightCommand } from "./oversight";

const usage = { costUsd: 0, inputTokens: 0, outputTokens: 0, durationMs: 1 };
const DIFF = "diff --git a/a.ts b/a.ts\n+eval(input);\n";

/** A board on which `against` vote no, `silent` can't be reached, and a senior who says `senior`. */
function board(who: { against?: string[]; silent?: string[]; senior?: boolean; config?: object }) {
  const asked: string[] = [];
  const saved: OversightReviewRecord[] = [];
  const has = (names: string[] | undefined, text: string) => names?.some((n) => text.includes(n));
  const port: OversightPort = {
    agent: {
      decide: async <T>({ instructions, data, schema }: DecideRequest<T>) => {
        asked.push(`${instructions}\n${data}`);
        const isSenior = instructions.includes("senior reviewer");
        if (has(who.silent, instructions) || (isSenior && who.senior === undefined))
          return err({ kind: "auth" as const, message: "not logged in", usage });
        const approve = isSenior ? who.senior : !has(who.against, instructions);
        const reason = approve ? "It is fine." : "a.ts runs what a stranger wrote.";
        return ok({ value: schema.parse({ approve, reason }), usage });
      },
    },
    settings: async (name, otherwise) =>
      name === "config.json"
        ? JSON.stringify({ ...JSON.parse(otherwise), ...who.config })
        : otherwise,
    prDiff: async (pr) => (pr === "7" ? ok(DIFF) : err({ kind: "failed", message: "not found" })),
    readText: async (path) => (path === "a.diff" ? DIFF : null),
    listReviews: async () => saved,
    saveReviewJson: async (_id, _text, record) => void saved.push(record),
    nextReviewId: () => "rev-1",
    nowIso: () => "2026-12-25T00:00:00Z",
  };
  const run = async (...args: string[]) => {
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { oversight: port });
    const code = await oversightCommand.run(args, ctx);
    return { code, out: io.outLines.join("").trim(), err: io.errLines.join("") };
  };
  return { run, asked, saved };
}
const gate = ["gate", "--diff", "a.diff", "--description", "Run it"];

test("every member reads the change, and only an approved one passes", async () => {
  const { run, asked } = board({});
  expect(await run(...gate)).toMatchObject({ code: 0, out: "approved" });
  expect(asked).toHaveLength(3);
  for (const text of asked) expect(text).toContain("eval(input)");
  const { run: refused } = board({ against: ["security-reviewer", "architecture-reviewer"] });
  const res = await refused(...gate);
  expect(res).toMatchObject({ code: 1, out: "rejected" });
  expect(res.err).toContain("✗ security-reviewer: a.ts runs what a stranger wrote.");
});

test("a board that nobody can reach approves nothing", async () => {
  const { run, saved } = board({ silent: ["reviewer"] });
  const res = await run(...gate);
  expect(res).toMatchObject({ code: 1, out: "pending" });
  expect(res.err).toContain("not logged in");
  expect(saved[0]?.status).toBe("pending");
});

test("a senior reviewer settles a split board, unless the settings leave it split", async () => {
  const against = ["security-reviewer"];
  const { run, asked } = board({ against, senior: true });
  expect(await run(...gate)).toMatchObject({ code: 0, out: "approved" });
  expect(asked.at(-1)).toContain("- security-reviewer is against it: a.ts runs");
  expect(await board({ against, senior: false }).run(...gate)).toMatchObject({ out: "rejected" });
  expect(await board({ against }).run(...gate)).toMatchObject({ code: 1, out: "deadlock" });
  const config = { auto_escalate_tier2: false };
  const split = board({ against, senior: true, config });
  expect(await split.run(...gate)).toMatchObject({ code: 1, out: "deadlock" });
  expect(split.asked).toHaveLength(3);
});

test("a reason to reject that is already known asks nobody", async () => {
  const { run, asked } = board({});
  const res = await run(...gate, "--reject-if", "2 critical findings");
  expect(res).toMatchObject({ code: 1, out: "rejected" });
  expect(asked).toEqual([]);
});

test("a pull request is judged by its diff, and the verdict is kept", async () => {
  const { run, saved } = board({});
  const res = await run("review", "--pr", "7");
  expect(res.code).toBe(0);
  expect(res.out).toContain("PR #7. Review rev-1: approved");
  expect(saved[0]?.votes).toHaveLength(3);
  expect((await run("history")).out).toContain("PR #7 (approved)");
  expect((await run("review", "--pr", "8")).err).toContain("not found");
  expect((await run("review")).code).toBe(1);
});

test("wrong settings stop the board instead of being replaced", async () => {
  const { run, asked } = board({ config: { quorum: 9 } });
  const res = await run(...gate);
  expect(res.code).toBe(1);
  expect(res.err).toContain("quorum is more than the 3 members");
  expect(asked).toEqual([]);
});

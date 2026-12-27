import { describe, expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import { createInMemoryDurability } from "../../../testing/in-memory-durability";
import type { RetroCause } from "../domain/run-retro";
import { runRetro } from "./retro";
import { fileRetroCauses, MAX_FILED_PER_RUN, type RetroFilePorts } from "./retro-file";

const cause = (id: string, over: Partial<RetroCause> = {}): RetroCause => ({
  id,
  stage: "review",
  reason: `review blocked 3 times (${id})`,
  outcome: "failed",
  runs: [{ runId: `run-${id}`, issue: 9236 }],
  fixable: true,
  lastEpoch: Date.parse("2026-12-23T10:00:00Z") / 1000,
  ...over,
});

function ports(opts: { allowed?: boolean; duplicateOf?: number | null } = {}) {
  const made: { title: string; body: string; labels: readonly string[]; key: string }[] = [];
  let next = 100;
  const p: RetroFilePorts = {
    queue: createInMemoryDurability(() => 1_000).queue,
    intake: async () =>
      ok({ allowed: opts.allowed ?? true, duplicateOf: opts.duplicateOf ?? null }),
    createIssue: async (_fence, key, input) => {
      made.push({ ...input, key });
      next += 1;
      return ok({ issue: next, action: "created" });
    },
  };
  return { p, made };
}

describe("retro runs --file", () => {
  test("files one issue per fixable cause, labelled for the pipeline and marked by cause", async () => {
    const { p, made } = ports();
    const lines = await fileRetroCauses([cause("a1"), cause("b2", { fixable: false })], p);
    expect(made).toHaveLength(1);
    expect(made[0]?.labels).toEqual(["shipwright", "retro"]);
    expect(made[0]?.title).toStartWith("retro: review stops runs:");
    expect(made[0]?.body).toContain("<!-- shipwright-retro: a1 -->");
    expect(made[0]?.key).toContain("a1");
    expect(lines).toEqual(["filed #101: retro: review stops runs: review blocked 3 times (a1)"]);
  });

  test(`files at most ${MAX_FILED_PER_RUN} issues a day`, async () => {
    const { p, made } = ports();
    const lines = await fileRetroCauses([cause("a"), cause("b"), cause("c"), cause("d")], p);
    expect(made).toHaveLength(MAX_FILED_PER_RUN);
    expect(lines.at(-1)).toBe(`not filed (at most ${MAX_FILED_PER_RUN} a day): d`);
  });

  test("the intake gate decides first: a duplicate or a full queue files nothing", async () => {
    const dup = ports({ allowed: false, duplicateOf: 77 });
    expect(await fileRetroCauses([cause("a")], dup.p)).toEqual(["already open as #77: a"]);
    const full = ports({ allowed: false });
    expect(await fileRetroCauses([cause("a")], full.p)).toEqual([
      "not filed (intake cap reached): a",
    ]);
    expect([...dup.made, ...full.made]).toHaveLength(0);
  });

  test("an earlier issue counts: fixed since, declined, and at most three a day", async () => {
    const { p, made } = ports();
    const issue = (id: string, closedAt: string | null, declined = false) => ({
      ...{ body: `<!-- shipwright-retro: ${id} -->\n`, closedAt, declined },
      createdAt: "2026-12-20T10:00:00Z",
    });
    const all = [
      issue("a", "2026-12-23T11:00:00Z"),
      issue("b", "2026-12-23T09:00:00Z"),
      issue("c", "2026-12-21T09:00:00Z", true),
      { ...issue("x", null), createdAt: "2026-12-23T12:00:00Z" },
      { ...issue("y", null), createdAt: "2026-12-23T12:00:00Z" },
    ];
    const now = () => Date.parse("2026-12-23T13:00:00Z");
    const lines = await fileRetroCauses([cause("a"), cause("b"), cause("c"), cause("d")], {
      ...p,
      now,
      earlier: async () => ok(all),
    });
    expect(made).toHaveLength(1);
    expect([lines[0], lines[2], lines[3]]).toEqual([
      "fixed since: a",
      "declined by a person: c",
      "not filed (at most 3 a day): d",
    ]);
    const blind = async () => err({ kind: "failed" as const, message: "no answer" });
    const refused = await fileRetroCauses([cause("d")], { ...p, earlier: blind });
    expect(refused).toEqual(["not filed (cannot read earlier retro issues: no answer)"]);
  });

  test("the same cause always carries the same idempotency key, so the writer files it once", async () => {
    const { p, made } = ports();
    await fileRetroCauses([cause("a")], p);
    await fileRetroCauses([cause("a")], p);
    expect(made.map((m) => m.key)).toHaveLength(2);
    expect(made[0]?.key).toBe(made[1]?.key ?? "");
  });

  test("runRetro runs --file prints the causes and what it filed; without --file it is a dry run", async () => {
    const event = {
      type: "pipeline.completed",
      ts_epoch: Date.parse("2026-12-23T10:00:00Z") / 1000,
      run_id: "r1",
      issue: 9236,
      outcome: "failed",
      failed_stage: "review",
      reason: "review blocked 3 times",
    };
    const store = {
      readEvents: async () => [event] as never,
      listRetroFiles: async () => [],
      saveRetroReport: async () => {},
      nowIso: () => "2026-12-23T12:00:00Z",
    };
    const { p, made } = ports();
    const out: string[] = [];
    const io = { out: (l: string) => out.push(l), err: (l: string) => out.push(l) };
    expect(await runRetro(["runs", "--hours", "6"], store, "1", io, () => p)).toBe(0);
    expect(out.join("\n")).toContain("Dry run");
    expect(made).toHaveLength(0);
    out.length = 0;
    expect(await runRetro(["runs", "--hours", "6", "--file"], store, "1", io, () => p)).toBe(0);
    expect(out.join("\n")).not.toContain("Dry run");
    expect(out.join("\n")).toContain("filed #101");
    expect(await runRetro(["runs", "--file"], store, "1", io)).toBe(1);
    const broken: RetroFilePorts = {
      ...p,
      createIssue: async () => err({ kind: "failed", message: "no label" }),
    };
    const later = {
      ...store,
      readEvents: async () => [{ ...event, reason: "another reason" }] as never,
    };
    expect(await runRetro(["runs", "--hours", "6", "--file"], later, "1", io, () => broken)).toBe(
      1,
    );
  });
});

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { ScriptPatchHandoff } from "./git-patch-handoff";
import { refusePatch } from "./patch-judge";

const SCRIPTS = resolve(import.meta.dir, "../../../scripts");

describe("an agent's patch", () => {
  let env: TestEnv;
  let repo: string;
  let base: string;
  const git = (...args: string[]): string => {
    const id = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
    const run = Bun.spawnSync(["git", ...id, ...args], { cwd: repo });
    if (run.exitCode !== 0) throw new Error(`git ${args[0]}: ${run.stderr}`);
    return run.stdout.toString().trim();
  };
  beforeEach(() => {
    env = createTestEnv();
    repo = join(env.root, "repo");
    mkdirSync(repo, { recursive: true });
    git("init", "-q", "-b", "main");
    writeFileSync(join(repo, "a.txt"), "one\n");
    git("add", ".");
    git("commit", "-q", "-m", "first");
    base = git("rev-parse", "HEAD");
  });
  afterEach(() => env.cleanup());

  /** Lets an agent change a clone, then brings its work back. */
  async function handOver(change: (dir: string) => void, budgets: Record<string, string> = {}) {
    const vars = {
      PATH: "/usr/local/bin:/usr/bin:/bin",
      HOME: env.home,
      TMPDIR: env.root,
      ...budgets,
    };
    const handoff = new ScriptPatchHandoff(new BunProcessRunner(), vars, SCRIPTS);
    const clone = await handoff.prepare(repo, base);
    if (!clone.ok) throw new Error(clone.error.message);
    change(clone.value);
    const done = await handoff.exportAndApply(repo, base, clone.value, "build: $(date) it's done");
    await handoff.cleanup(clone.value);
    return done.ok ? done.value : done.error.message;
  }
  const andThen = (happens: () => void) => (dir: string) => {
    add(dir);
    happens();
  };
  const add = (dir: string) => writeFileSync(join(dir, "b.txt"), "two\n");

  test("lands as one commit of the pipeline", async () => {
    const done = await handOver(add);
    expect(done).toEqual({ applied: true, sha: git("rev-parse", "HEAD") });
    expect(git("log", "-1", "--format=%an %s")).toBe(
      "shipwright-pipeline build: $(date) it's done",
    );
    expect(readFileSync(join(repo, "b.txt"), "utf8")).toBe("two\n");
  });

  const edit = (dir: string, path: string) => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), "changed\n");
  };

  test("lands without the decision record it also changed, and says so (#9396)", async () => {
    const record = "docs/adr/0017-pr-steward.md";
    const done = await handOver((dir) => {
      add(dir);
      edit(dir, record);
    });
    expect(done).toMatchObject({ applied: true, leftOut: [record] });
    expect(git("show", "--name-only", "--format=", "HEAD")).toBe("b.txt");
  });

  test("is refused whole for another protected file, or when it is only a record", async () => {
    const record = "docs/adr/0017-pr-steward.md";
    const both = await handOver((dir) => {
      add(dir);
      edit(dir, record);
      edit(dir, ".github/workflows/ci.yml");
    });
    expect(both).toContain("protected path: .github/workflows/ci.yml");
    expect(await handOver((dir) => edit(dir, record))).toContain(`protected path: ${record}`);
    expect(git("rev-parse", "HEAD")).toBe(base);
  });

  test("the engineer can be told which paths are protected", async () => {
    const vars = { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: env.home };
    const paths = await new ScriptPatchHandoff(
      new BunProcessRunner(),
      vars,
      SCRIPTS,
    ).protectedPaths();
    expect(paths).toEqual(expect.arrayContaining(["docs/adr/*", ".github/workflows/*"]));
  });

  test("lands only when the caller has nothing against its files either", async () => {
    const vars = { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: env.home, TMPDIR: env.root };
    const handoff = new ScriptPatchHandoff(new BunProcessRunner(), vars, SCRIPTS);
    const clone = await handoff.prepare(repo, base);
    if (!clone.ok) throw new Error(clone.error.message);
    add(clone.value);
    writeFileSync(join(clone.value, "a.txt"), "uno\nmore\n");
    let seen: unknown;
    const land = (why: string | null) =>
      handoff.exportAndApply(repo, base, clone.value, "test", (files) => {
        seen = files;
        return why;
      });
    expect(await land("not these")).toMatchObject({ ok: false, error: { message: "not these" } });
    expect(git("rev-parse", "HEAD")).toBe(base);
    expect(seen).toEqual([
      { path: "a.txt", added: 2, deleted: 1 },
      { path: "b.txt", added: 1, deleted: 0 },
    ]);
    expect(await land(null)).toMatchObject({ ok: true, value: { applied: true } });
    await handoff.cleanup(clone.value);
  });

  test("lands on top of another agent's patch, though both started from the same commit", async () => {
    const handoff = new ScriptPatchHandoff(
      new BunProcessRunner(),
      { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: env.home, TMPDIR: env.root },
      SCRIPTS,
    );
    const land = async (name: string, change: (dir: string) => void, head: string) => {
      const made = await handoff.prepare(repo, base);
      if (!made.ok) throw new Error(made.error.message);
      change(made.value);
      const clone = await handoff.carryOver(repo, base, made.value, head);
      await handoff.cleanup(made.value);
      if (!clone.ok) return clone;
      const done = await handoff.exportAndApply(repo, head, clone.value, name);
      await handoff.cleanup(clone.value);
      return done;
    };
    const first = await land("first", add, base);
    const head = git("rev-parse", "HEAD");
    expect(first).toEqual({ ok: true, value: { applied: true, sha: head } });
    const other = (dir: string) => {
      writeFileSync(join(dir, "a.txt"), "one\nmore\n");
      writeFileSync(join(dir, "c.txt"), "three\n");
    };
    expect(await land("second", other, head)).toMatchObject({ ok: true, value: { applied: true } });
    expect(git("ls-files")).toBe("a.txt\nb.txt\nc.txt");
    // One that does not fit to what landed meanwhile changes nothing.
    const now = git("rev-parse", "HEAD");
    const clash = (dir: string) => writeFileSync(join(dir, "b.txt"), "mine\n");
    expect((await land("third", clash, now)).ok).toBe(false);
    expect(git("rev-parse", "HEAD")).toBe(now);
    expect(git("status", "--porcelain")).toBe("");
    expect(readdirSync(env.root).filter((f) => f.startsWith("sw-"))).toEqual([]);
  });

  test("without a change makes no commit", async () => {
    expect(await handOver(() => {})).toEqual({ applied: false });
    expect(git("rev-parse", "HEAD")).toBe(base);
  });

  test("is refused with its reason, and leaves no trace", async () => {
    const link = (dir: string) => symlinkSync("/etc/passwd", join(dir, "link"));
    expect(await handOver(link)).toContain("patch refused: symlink or submodule entry in patch");
    const two = (dir: string) => {
      add(dir);
      writeFileSync(join(dir, "c.txt"), "three\nfour\n");
    };
    expect(await handOver(two, { HANDOFF_MAX_FILES: "1" })).toContain("files 2 > budget 1");
    expect(await handOver(two, { HANDOFF_MAX_ADDED: "2" })).toContain("added lines 3 > budget 2");
    expect(git("rev-parse", "HEAD")).toBe(base);
    expect(git("status", "--porcelain")).toBe("");
    expect(readdirSync(env.root).filter((f) => f.startsWith("sw-"))).toEqual([]);
  });

  test("never lands on other code than it was made for", async () => {
    const commit = () => void git("commit", "-q", "--allow-empty", "-m", "meanwhile");
    expect(await handOver(andThen(commit))).toContain("trusted checkout is at");
    git("reset", "-q", "--hard", base);
    const edit = () => writeFileSync(join(repo, "a.txt"), "edited\n");
    expect(await handOver(andThen(edit))).toContain("has uncommitted changes:  M a.txt");
  });
});

test("facts that can't be read refuse the patch", () => {
  const facts = (budgets: string, stat = "1\t0\ta.txt") => `abc\n\n\n${budgets}\n${stat}`;
  expect(refusePatch(facts("60 3000 800"), "abc")).toBeNull();
  for (const budgets of ["", "60", "60 3000 many"]) {
    expect(refusePatch(facts(budgets), "abc")).toContain("patch refused");
  }
  expect(refusePatch("", "abc")).toContain("trusted checkout is at");
  // The budgets hold here too, whatever the judge said.
  expect(refusePatch(facts("60 3000 800", "1\t801\ta.txt"), "abc")).toContain("budgets");
});

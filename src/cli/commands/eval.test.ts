import { describe, expect, test } from "bun:test";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { FakeFileReader } from "../../testing/fake-file-reader";
import { evalCommand } from "./eval";

const runs = (cases: number, passes: (c: number) => boolean) =>
  Array.from({ length: cases }, (_, c) =>
    Array.from({ length: 3 }, () => ({ case: `c${c}`, pass: passes(c), costUsd: 1 })),
  ).flat();

const files = new FakeFileReader({
  "/inc.json": JSON.stringify({ policy: "routing-v1", runs: runs(16, () => false) }),
  "/better.json": JSON.stringify({ policy: "routing-v2", runs: runs(16, (c) => c < 6) }),
  "/same.json": JSON.stringify({ policy: "routing-v2", runs: runs(16, () => false) }),
  "/short.json": JSON.stringify({ policy: "x", runs: [{ case: "c0", pass: true, costUsd: 1 }] }),
  "/bad.json": "{not json",
});

async function run(args: string[]) {
  const io = captureIO();
  const code = await evalCommand.run(args, commandContext(io, undefined, {}, files));
  return { code, io };
}

describe("eval score", () => {
  test("prints mean pass^3, cases, runs and spend", async () => {
    const { code, io } = await run(["score", "--results", "/better.json"]);
    expect(code).toBe(0);
    expect(io.outLines[0]).toBe("routing-v2: pass^3 37.5% over 16 case(s), 48 run(s), $48.00");
  });

  test("json output carries per-case scores", async () => {
    const { io } = await run(["score", "--results", "/better.json", "--json", "--k", "1"]);
    expect(JSON.parse(io.outLines.join("\n"))).toMatchObject({ k: 1, meanPassK: 0.375 });
  });

  test("too few runs per case or unreadable files exit 1", async () => {
    expect((await run(["score", "--results", "/short.json"])).code).toBe(1);
    expect((await run(["score", "--results", "/bad.json"])).code).toBe(1);
    expect((await run(["score", "--results", "/missing.json"])).code).toBe(1);
  });
});

describe("eval ratchet", () => {
  test("a superior candidate is accepted with exit 0", async () => {
    const { code, io } = await run([
      "ratchet",
      "--incumbent",
      "/inc.json",
      "--candidate",
      "/better.json",
    ]);
    expect(code).toBe(0);
    expect(io.outLines[0]).toStartWith("✓ accept routing-v2 over routing-v1: superior");
  });

  test("a candidate that is no better is rejected with exit 3", async () => {
    const { code, io } = await run([
      "ratchet",
      "--incumbent",
      "/inc.json",
      "--candidate",
      "/same.json",
      "--json",
    ]);
    expect(code).toBe(3);
    expect(JSON.parse(io.outLines.join("\n")).verdict).toMatchObject({ accept: false, ties: 16 });
  });

  test("unpaired cases fail closed with exit 1", async () => {
    expect(
      (await run(["ratchet", "--incumbent", "/inc.json", "--candidate", "/short.json"])).code,
    ).toBe(1);
  });
});

describe("eval mine (W2-23)", () => {
  test("mines git history commits into a validated HoldoutManifest JSON and supports --out", async () => {
    const sha = "a".repeat(40);
    const parent = "1".repeat(40);
    const written = new Map<string, string>();
    const io = captureIO();
    const ws = {
      home: "/fake",
      cwd: "/fake/repo",
      env: {},
      runEvents: async () => [],
      appendText: async () => {},
      readText: async () => null,
      writeText: async (p: string, c: string) => {
        written.set(p, c);
      },
      exists: async () => false,
      listDir: async () => [],
      remove: async () => {},
      run: async (argv: readonly string[]) => {
        if (argv[1] === "rev-parse") {
          return { exitCode: 0, stdout: `${sha}\n`, stderr: "", timedOut: false };
        }
        if (argv[1] === "remote") {
          return {
            exitCode: 0,
            stdout: "https://github.com/sethdford/shipwright.git\n",
            stderr: "",
            timedOut: false,
          };
        }
        return {
          exitCode: 0,
          stdout: `\u001e${sha}\u001f${parent}\u001f2026-12-21T10:00:00Z\u001ffix(delivery): add guard (#9085)\u001f\u001f10\t2\tsrc/a.ts\n14\t0\tsrc/a.test.ts\n`,
          stderr: "",
          timedOut: false,
        };
      },
    };
    const code = await evalCommand.run(
      ["mine", "--limit", "5", "--out", "/out.json", "--json"],
      commandContext(io, undefined, {}, files, { workspace: ws }),
    );
    expect(code).toBe(0);
    const parsed = JSON.parse(io.outLines.join("\n"));
    expect(parsed.manifest.repo).toBe("sethdford/shipwright");
    expect(parsed.manifest.cases.length).toBe(1);
    expect(written.has("/out.json")).toBe(true);
  });
});

describe("eval run (W2-22)", () => {
  test("executes manifest cases in disposable worktree, cleans up, and writes ratchet-ready JSON", async () => {
    const sha = "a".repeat(40);
    const manifestJson = JSON.stringify({
      version: 1,
      repo: "sethdford/shipwright",
      commitSha: sha,
      cases: [
        {
          id: "c-1",
          issue: 9085,
          problem: "Fix guard",
          baseSha: sha,
          tier: "small",
          split: "holdout",
          scenarios: [{ id: "s1", description: "passes", mode: "executable" }],
          oracleCommands: [["bun", "test", "src/a.test.ts"]],
        },
      ],
    });
    const written = new Map<string, string>();
    const cmds: string[] = [];
    const io = captureIO();
    const ws = {
      home: "/fake",
      cwd: "/fake/repo",
      env: {},
      runEvents: async () => [],
      appendText: async () => {},
      readText: async (p: string) => (p === "/manifest.json" ? manifestJson : null),
      writeText: async (p: string, c: string) => {
        written.set(p, c);
      },
      exists: async () => false,
      listDir: async () => [],
      remove: async () => {},
      run: async (argv: readonly string[]) => {
        cmds.push(argv.join(" "));
        return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
      },
    };
    const code = await evalCommand.run(
      ["run", "--manifest", "/manifest.json", "--policy", "v9.2", "--out", "/res.json", "--json"],
      commandContext(io, undefined, {}, files, { workspace: ws }),
    );
    expect(code).toBe(0);
    expect(cmds.some((c) => c.startsWith("git worktree add --detach"))).toBe(true);
    expect(cmds.some((c) => c.startsWith("git worktree remove --force"))).toBe(true);
    const parsed = JSON.parse(io.outLines.join("\n"));
    expect(parsed.summary.meanPassK).toBe(1);
    expect(written.has("/res.json")).toBe(true);
  });
});

describe("usage", () => {
  test("help exits 0 and bad arguments exit 2", async () => {
    expect((await run(["--help"])).code).toBe(0);
    expect((await run(["ratchet", "--help"])).code).toBe(0);
    expect((await run(["mine", "--help"])).code).toBe(0);
    expect((await run(["run", "--help"])).code).toBe(0);
    expect((await run([])).code).toBe(2);
    expect((await run(["score"])).code).toBe(2);
    expect((await run(["mine", "--limit", "0"])).code).toBe(2);
    expect((await run(["mine", "--split", "nope"])).code).toBe(2);
    expect((await run(["run", "--manifest", "/m.json"])).code).toBe(2);
    expect(
      (await run(["run", "--manifest", "/m.json", "--policy", "p", "--mode", "bad"])).code,
    ).toBe(2);
    expect((await run(["ratchet", "--incumbent", "/inc.json"])).code).toBe(2);
    expect((await run(["score", "--results", "/a", "--k", "0"])).code).toBe(2);
    expect((await run(["score", "--results"])).code).toBe(2);
    expect((await run(["score", "--results", "/a", "--nope", "x"])).code).toBe(2);
  });
});

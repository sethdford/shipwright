import { expect, test } from "bun:test";
import { factsWorld } from "../../../testing/facts-world";
import { proveRepo } from "./prove-repo";

const LIMITS = { root: "/p", ref: "HEAD", commandMs: 60_000, totalMs: 600_000 };

async function prove(...world: Parameters<typeof factsWorld>) {
  const w = factsWorld(...world);
  const proven = await proveRepo(w.ports.env, w.ports.tests, LIMITS);
  if (!proven.ok) throw new Error(proven.why);
  return { ...w, facts: proven.facts };
}

test("only a command that ran becomes a fact; the others are listed with the reason", async () => {
  const files = {
    Makefile: "test:\n\tgo test ./...\nlint:\n\tnope\n",
    "CONTRIBUTING.md": "Run `make test`, then `golangci-lint run`.\n",
  };
  const { facts, f } = await prove(files, {
    "make test": {},
    "make lint": { exitCode: 2, stderr: "nope: not found" },
    "golangci-lint run": {},
  });
  expect(facts.commands.map((c) => [c.role, c.command, c.from])).toEqual([
    ["test", "make test", "Makefile"],
    ["lint", "golangci-lint run", "CONTRIBUTING.md"],
  ]);
  expect(facts.refused).toEqual([
    { role: "lint", command: "make lint", from: "Makefile", why: "ended with 2: nope: not found" },
  ]);
  // Everything ran in the clean copy, which is gone now.
  expect(f.ran.every((r) => r.cwd.startsWith("/scratch/"))).toBe(true);
  expect([...f.trees.keys()]).toEqual(["/p"]);
});

test("tests that fail without a change are named, and those that fail only once are called unsteady", async () => {
  let run = 0;
  const { facts } = await prove(
    { Makefile: "test:\n" },
    {
      "make test": () => ({
        exitCode: 1,
        stdout: run++ === 0 ? "FAILED a\nFAILED b\n" : "FAILED a\n",
      }),
    },
  );
  expect(facts.commands[0]).toMatchObject({ result: "fails", failing: ["a"], flaky: ["b"] });
});

test("a test command that fails without naming a test is refused", async () => {
  const { facts } = await prove({ Makefile: "test:\n" }, { "make test": { exitCode: 1 } });
  expect(facts.commands).toEqual([]);
  expect(facts.refused[0]?.why).toContain("ended with 1");
});

test("a suite that does not end is recorded as slow, and a later one that ends wins", async () => {
  const slow = { "make test": { timedOut: true, exitCode: 124 } };
  const one = await prove({ Makefile: "test:\n" }, slow);
  expect(one.facts.commands[0]).toMatchObject({ command: "make test", result: "slow" });
  const guide = { Makefile: "test:\n", "README.md": "`pytest tests/unit`" };
  const two = await prove(guide, { ...slow, "pytest tests/unit": {} });
  expect(two.facts.commands.map((c) => c.command)).toEqual(["pytest tests/unit"]);
});

test("the command for one file is kept only when it works on a file that is there", async () => {
  const files = { Makefile: "test:\n", "tests/test_a.py": "def test_a(): pass" };
  const oneFile = (_: string, path: string) => ({
    template: ["pytest", "{file}"],
    argv: ["pytest", path],
  });
  const good = await prove(files, { "make test": {}, "pytest tests/test_a.py": {} }, { oneFile });
  expect(good.facts.commands[0]?.oneFile).toBe("pytest {file}");
  const bad = await prove(files, { "make test": {} }, { oneFile });
  expect(bad.facts.commands[0]).not.toHaveProperty("oneFile");
});

test("a repository whose packages cannot be had says so, and no command counts", async () => {
  const { facts } = await prove(
    { "package.json": '{"scripts":{"test":"jest"}}', "package-lock.json": "v1" },
    {
      "node --version": { stdout: "v22\n" },
      "npm ci": { exitCode: 1, stderr: "npm error E404 no such package" },
      "npm test": {},
    },
  );
  expect(facts.setup.works).toBe(false);
  expect(facts.setup.why).toContain("E404");
  expect(facts.commands).toEqual([]);
});

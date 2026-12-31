import { describe, expect, test } from "bun:test";
import { ok } from "../../../shared/kernel/result";
import { fakeAcceptance } from "../../../testing/fake-acceptance";
import { makePipelinePorts } from "../../../testing/fake-pipeline-ports";
import { parsePipelineArgs } from "../domain/pipeline-args";
import { runPipelineCommand } from "./pipeline";

function startArgs() {
  const r = parsePipelineArgs(["start", "--goal", "Add JWT", "--skip-gates"]);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

function withFormatter(cmd: string, formatterPasses: boolean) {
  const env = makePipelinePorts();
  const ran: { cmd: string; cwd: string; linkedFirst: boolean }[] = [];
  const linked: string[] = [];
  env.ports.handoff.linkDependencies = async (_repo, dir) => {
    linked.push(dir);
  };
  const tests = env.ports.commands.run;
  env.ports.git.detectFormatCmd = async () => cmd;
  env.ports.commands.run = async (command, cwd, timeoutMs) => {
    if (command !== cmd) return tests(command, cwd, timeoutMs);
    ran.push({ cmd: command, cwd, linkedFirst: linked.includes(cwd) });
    return ok({ passed: formatterPasses, timedOut: false, tail: "x.ts:1 lint/noExplicitAny" });
  };
  return { env, ran };
}

describe("the repository's formatter runs on the candidate before handoff", () => {
  test("a repo with a format script gets it run once, in the candidate's clone", async () => {
    const { env, ran } = withFormatter("bun run format", true);
    const out: string[] = [];
    const res = await runPipelineCommand(startArgs(), env.ports, (l) => out.push(l));
    expect(res.ok && res.value.status === "complete").toBe(true);
    expect(ran).toEqual([{ cmd: "bun run format", cwd: "/tmp/scratch", linkedFirst: true }]);
    expect(out.some((l) => l.includes("Formatted the change with `bun run format`"))).toBe(true);
  });

  test("files that the change does not touch are put back", async () => {
    const { env, ran } = withFormatter("npm run format", true);
    const putBack: string[] = [];
    env.ports.git.filesUnlike = async () =>
      ran.length === 0 ? ["src/a.ts"] : ["README.md", "src/a.ts", "src/b.ts"];
    env.ports.git.putBack = async (_cwd, files) => {
      putBack.push(...files);
    };
    await runPipelineCommand(startArgs(), env.ports, () => {});
    expect(putBack).toEqual(["README.md", "src/b.ts"]);
  });

  test("a formatter that the project does not use changes nothing", async () => {
    const { env, ran } = withFormatter("ruff format .", true);
    const putBack: string[] = [];
    env.ports.git.filesUnlike = async (_cwd, base) => {
      if (base === "HEAD") return [];
      return ran.length === 0 ? ["a.py"] : ["a.py", "b.py", "c.py"];
    };
    env.ports.git.countLike = async () => 3;
    env.ports.git.putBack = async (_cwd, files) => {
      putBack.push(...files);
    };
    const out: string[] = [];
    await runPipelineCommand(startArgs(), env.ports, (l) => out.push(l));
    expect(putBack).toEqual(["b.py", "c.py", "a.py"]);
    expect(out.join("\n")).toContain("Not formatted: `ruff format .`");
  });

  test("a formatter that fails is reported and the change goes on", async () => {
    const { env, ran } = withFormatter("bun run format", false);
    const out: string[] = [];
    const res = await runPipelineCommand(startArgs(), env.ports, (l) => out.push(l));
    expect(res.ok && res.value.status === "complete").toBe(true);
    expect(ran).toHaveLength(1);
    expect(out.some((l) => l.includes("failed; the change goes on as it is"))).toBe(true);
    expect(out).toContain("    x.ts:1 lint/noExplicitAny");
  });

  test.each([
    [true, ["src/b.ts"], "  Generated again: docs/cli.md"],
    [
      false,
      ["docs/cli.md", "src/b.ts"],
      "  ⚠ `bun run generate` failed; the change goes on as it is",
    ],
  ])(
    "generated files are written again when the generator passes: %p",
    async (passes, back, said) => {
      const { env, ran } = withFormatter("bun run generate", passes);
      env.ports.git.detectFormatCmd = async () => "";
      env.ports.git.detectGenerateCmd = async () => "bun run generate";
      env.ports.git.generatedFiles = async () => ["docs/cli.md", "docs/same.md"];
      env.ports.git.filesUnlike = async () =>
        ran.length === 0 ? ["src/a.ts"] : ["docs/cli.md", "src/a.ts", "src/b.ts"];
      const putBack: string[] = [];
      env.ports.git.putBack = async (_cwd, files) => {
        putBack.push(...files);
      };
      const out: string[] = [];
      await runPipelineCommand(startArgs(), env.ports, (l) => out.push(l));
      expect(putBack).toEqual(back);
      expect(out).toContain(said);
    },
  );

  test("a build that changed nothing generates nothing", async () => {
    const { env, ran } = withFormatter("bun run generate", true);
    env.ports.git.detectFormatCmd = async () => "";
    env.ports.git.detectGenerateCmd = async () => "bun run generate";
    env.ports.git.filesUnlike = async () => [];
    await runPipelineCommand(startArgs(), env.ports, () => {});
    expect(ran).toHaveLength(0);
  });

  test("a repo without a formatter runs nothing extra", async () => {
    const { env, ran } = withFormatter("", true);
    const res = await runPipelineCommand(startArgs(), env.ports, () => {});
    expect(res.ok && res.value.status === "complete").toBe(true);
    expect(ran).toHaveLength(0);
  });

  test("acceptance tests are formatted before they are locked, with the same command", async () => {
    const { env } = withFormatter("bun run format", true);
    const acceptance = fakeAcceptance();
    const ports = { ...env.ports, acceptance };
    const r = parsePipelineArgs([
      "start",
      "--goal",
      "Add JWT",
      "--skip-gates",
      "--acceptance",
      "enforce",
    ]);
    if (!r.ok) throw new Error(r.error);
    await runPipelineCommand(r.value, ports, () => {});
    expect(acceptance.prepares.map((p) => p.formatCmd)).toEqual(["bun run format"]);
  });
});

import { describe, expect, test } from "bun:test";
import { type FakeAnswer, fakeWorkspace } from "../../../testing/fake-workspace";
import { runSession } from "./session";

const team = (agent: string, ...keywords: string[]) =>
  JSON.stringify({ keywords, agents: [{ name: agent, role: "works" }] });
const FILES = {
  "/pkg/tmux/templates/bug-fix.json": team("fixer", "fix"),
  "/pkg/tmux/templates/refactor.json": team("mover", "refactor"),
  "/home/.shipwright/templates/bug-fix.json": team("my-fixer", "fix"),
  "/home/.shipwright/templates/broken.json": "{",
  "/home/.shipwright/templates/README.md": "no template",
};

function setup(tmux: Readonly<Record<string, FakeAnswer>> = {}) {
  const usual: Record<string, FakeAnswer> = {
    "list-windows": { stdout: "bash\nclaude-old\n" },
    "new-window": { stdout: "@7\n" },
  };
  const world = fakeWorkspace({
    files: FILES,
    env: { PATH: "/bin" },
    answer: ([program, command = ""]) => {
      if (program === "tmux") return { ...usual, ...tmux }[command] ?? {};
      return { stdout: "Run the tests.\n" };
    },
  });
  const run = (...args: string[]) => runSession(args, world.ws, world.io);
  const opened = () => world.ran.find((argv) => argv[1] === "new-window");
  return { ...world, run, opened };
}

describe("shipwright session", () => {
  test("starts Claude through the agent launcher, with the goal as one argument", async () => {
    const { run, ran, opened, output } = setup();
    const goal = "Fix 'it' $(date); rm -rf /";
    expect(await run("t1", "--goal", goal)).toBe(0);
    const argv = opened() ?? [];
    expect(argv.slice(2, 12)).toEqual([
      ...["-P", "-F", "#{window_id}", "-n", "claude-t1"],
      ...["-c", "/repo", "-e", "PATH=/bin", "/pkg/scripts/lib/agent-exec.sh"],
    ]);
    expect(argv[12]).toBe("claude");
    expect(argv).toHaveLength(14);
    expect(argv[13]).toStartWith(`GOAL: ${goal}\n`);
    expect(argv[13]).toContain('- "my-fixer": works');
    expect(argv[13]).toContain("Run the tests.");
    expect(ran).toContainEqual(["tmux", "set-option", "-w", "-t", "@7", "remain-on-exit", "on"]);
    expect(output()).toContain("Claude is starting in window 'claude-t1'");
  });

  test("without a goal and a template Claude starts and waits for the person", async () => {
    const { run, opened } = setup();
    expect(await run("t1")).toBe(0);
    expect(opened()?.slice(-2)).toEqual(["/pkg/scripts/lib/agent-exec.sh", "claude"]);
  });

  test("--no-launch only opens the window, and --dry-run not even that", async () => {
    const { run, opened, output } = setup();
    expect(await run("t1", "-t", "refactor", "--dry-run")).toBe(0);
    expect(output()).toContain('- "mover": works');
    expect(await run("--dry-run")).toBe(0);
    expect(output()).toContain("without instructions");
    expect(opened()).toBeUndefined();
    expect(await run("t1", "-t", "refactor.json", "--no-launch")).toBe(0);
    expect(opened()?.at(-1)).toBe("PATH=/bin");
    expect(output()).toContain("Start Claude in it yourself");
  });

  test("never says that a team started when it did not", async () => {
    for (const [tmux, name, message] of [
      [{ "list-windows": { exitCode: 1, stderr: "no server running" } }, "t1", "no server running"],
      [{ "new-window": { exitCode: 1, stderr: "no space" } }, "t1", "no space"],
      [{}, "old", "already exists"],
    ] as const) {
      const { run, output, errors } = setup(tmux);
      expect(await run(name)).toBe(1);
      expect(errors()).toContain(message);
      expect(output()).toBe("");
    }
  });

  test("refuses what it does not understand", async () => {
    const { run, ran, errors, output } = setup();
    for (const [args, message] of [
      [["--fast"], "Unknown option: --fast"],
      [["a", "b"], "Unexpected argument: b"],
      [["../a"], "is not a name"],
      [["-t", "../../etc/x"], "is not a name"],
      [["-t", "broken"], "There are: bug-fix, refactor"],
    ] as const) {
      expect(await run(...args)).toBe(1);
      expect(errors()).toContain(message);
    }
    expect(ran).toEqual([]);
    expect(await run("--help")).toBe(0);
    expect(output()).toContain("--no-launch");
  });
});

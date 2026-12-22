import { describe, expect, test } from "bun:test";
import { type FakeAnswer, fakeWorkspace } from "../../../testing/fake-workspace";
import { runUpgrade } from "./upgrade";

const CHECKOUT = { "/src/sw/scripts/sw": "#!/bin/sh\n", "/src/sw/tmux/tmux.conf": "new\n" };

function machine(options: {
  files?: Record<string, string>;
  linksTo?: string;
  env?: Record<string, string>;
  ln?: FakeAnswer;
}) {
  return fakeWorkspace({
    files: { ...CHECKOUT, ...options.files },
    env: options.env,
    answer: (argv) => {
      if (argv[0] === "git") return { stdout: `${argv[2]}\n` };
      if (argv[0] === "readlink") {
        return options.linksTo ? { stdout: `${options.linksTo}\n` } : { exitCode: 1 };
      }
      return argv[0] === "ln" ? (options.ln ?? {}) : {};
    },
  });
}

describe("upgrade", () => {
  test("a folder that is no checkout is refused, and nothing is touched", async () => {
    const m = machine({});
    expect(await runUpgrade(["--repo-path", "/elsewhere", "--apply"], m.ws, m.io)).toBe(1);
    expect(m.errors()).toContain("Not a Shipwright checkout: /elsewhere");
    expect(m.ran.some(([program]) => program === "ln")).toBe(false);
  });

  test("a look says what is missing and changes nothing", async () => {
    const m = machine({ env: { SHIPWRIGHT_REPO_PATH: "/src/sw" } });
    const before = [...m.files];
    expect(await runUpgrade([], m.ws, m.io)).toBe(0);
    const said = m.output();
    expect(said).toContain("MISSING  ~/.local/bin/shipwright");
    expect(said).toContain("--apply");
    expect([...m.files]).toEqual(before);
    expect(m.ran.some(([program]) => program === "ln")).toBe(false);
  });

  test("the command becomes a link, because a copy could not find its code", async () => {
    const m = machine({});
    expect(await runUpgrade(["--repo-path", "/src/sw", "--apply"], m.ws, m.io)).toBe(0);
    expect(m.ran).toContainEqual([
      "ln",
      "-sfn",
      "/src/sw/scripts/sw",
      "/home/.local/bin/shipwright",
    ]);
    expect(m.files.get("/home/.tmux/tmux.conf")).toBe("new\n");
    expect(m.output()).toContain("installed  ~/.local/bin/shipwright");
  });

  test("an own tmux.conf is kept, and a command that was a file is backed up", async () => {
    const m = machine({
      files: { "/home/.tmux/tmux.conf": "mine\n", "/home/.local/bin/shipwright": "old copy" },
    });
    expect(await runUpgrade(["--repo-path", "/src/sw", "--apply"], m.ws, m.io)).toBe(0);
    expect(m.files.get("/home/.tmux/tmux.conf")).toBe("mine\n");
    expect(m.output()).toContain("yours, kept  ~/.tmux/tmux.conf");
    const bin = "/home/.local/bin/shipwright";
    expect(m.ran).toContainEqual(["cp", "-p", bin, `${bin}.pre-upgrade.bak`]);
  });

  test("an installation that is current needs nothing", async () => {
    const m = machine({
      linksTo: "/src/sw/scripts/sw",
      files: { "/home/.tmux/tmux.conf": "new\n" },
    });
    expect(await runUpgrade(["--repo-path", "/src/sw"], m.ws, m.io)).toBe(0);
    expect(m.output()).not.toContain("--apply");
  });

  test("a link that cannot be made is a failure", async () => {
    const m = machine({ ln: { exitCode: 1, stderr: "read-only file system" } });
    expect(await runUpgrade(["--repo-path", "/src/sw", "--apply"], m.ws, m.io)).toBe(1);
    expect(m.errors()).toContain("read-only file system");
  });

  test("help", async () => {
    const m = machine({});
    expect(await runUpgrade(["--help"], m.ws, m.io)).toBe(0);
    expect(m.output()).toContain("--repo-path");
  });
});

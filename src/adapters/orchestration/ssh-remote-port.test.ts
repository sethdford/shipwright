import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MachineEntry } from "../../contexts/orchestration";
import type { ProcessRequest, ProcessResult } from "../../shared/kernel/ports";
import { createInMemoryDurability } from "../../testing/in-memory-durability";
import { createTestEnv } from "../../testing/test-env";
import { buildRemotePort } from "./ssh-remote-port";

const FAR: MachineEntry = {
  name: "far",
  host: "far.example",
  role: "worker",
  ssh_user: "ada",
  shipwright_path: "/opt/it's here",
  max_workers: 2,
  registered_at: "",
};

function world(answer: (request: ProcessRequest) => Partial<ProcessResult> = () => ({})) {
  const env = createTestEnv();
  const ran: (readonly string[])[] = [];
  const runner = {
    run: async (request: ProcessRequest): Promise<ProcessResult> => {
      ran.push(request.argv);
      return { exitCode: 0, stdout: "", stderr: "", timedOut: false, ...answer(request) };
    },
  };
  const port = buildRemotePort(
    { HOME: env.home },
    createInMemoryDurability(() => 0),
    runner,
    "/src/sw",
  );
  return { env, ran, port };
}

describe("the health of a machine", () => {
  test("another machine is asked in one call, with its own shipwright", async () => {
    const status = JSON.stringify({ daemon: { active_jobs: [{}, {}] } }, null, 2);
    const { env, port, ran } = world(() => ({ stdout: `4242|3\n${status}\n` }));
    expect(await port.probeMachineHealth(FAR)).toBe("4242|3|2");
    expect(ran).toHaveLength(1);
    expect(ran[0]).toContain("ada@far.example");
    expect(ran[0]?.at(-1)).toContain("'/opt/it'\\''s here/scripts/sw' status --json");
    env.cleanup();
  });

  test("a machine without a working shipwright is still reachable", async () => {
    const { env, port } = world(() => ({ stdout: "none|0\n" }));
    expect(await port.probeMachineHealth(FAR)).toBe("none|0|0");
    env.cleanup();
  });

  test("a machine that does not answer is an error", async () => {
    const { env, port } = world(() => ({ exitCode: 255 }));
    expect(await port.probeMachineHealth(FAR)).toBe("error|0|0");
    env.cleanup();
  });

  test("this machine is read directly, from the run history", async () => {
    const { env, port, ran } = world();
    const line = (type: string, issue: number) =>
      JSON.stringify({ type, issue, ts: "2026-01-01T00:00:00Z" });
    writeFileSync(
      join(env.stateDir, "events.jsonl"),
      [line("daemon.spawn", 1), line("daemon.spawn", 2), line("daemon.reap", 1)].join("\n"),
    );
    const here = { ...FAR, host: "localhost" };
    expect(await port.probeMachineHealth(here)).toBe("none|0|1");
    writeFileSync(join(env.stateDir, "daemon.pid"), "not a pid");
    expect(await port.probeMachineHealth(here)).toBe("none|0|1");
    expect(ran).toEqual([]);
    env.cleanup();
  });
});

describe("deploying to a machine", () => {
  const command = (request: ProcessRequest) => request.argv.at(-1) ?? "";

  test("copies, installs and asks for the version", async () => {
    const { env, port, ran } = world((r) =>
      command(r).includes("--version") ? { stdout: "shipwright 9.9\n" } : {},
    );
    expect(await port.deployToRemote(FAR)).toEqual({
      ok: true,
      installWarn: false,
      verifiedVersion: "shipwright 9.9",
    });
    expect(ran.map((argv) => argv[0])).toEqual(["ssh", "rsync", "ssh", "ssh"]);
    expect(ran[1]).toContain("/src/sw/");
    env.cleanup();
  });

  test("names the step that failed", async () => {
    const noFolder = world(() => ({ exitCode: 1 }));
    expect((await noFolder.port.deployToRemote(FAR)).failedStep).toBe("mkdir");
    const noCopy = world((r) => (r.argv[0] === "rsync" ? { exitCode: 1 } : {}));
    expect((await noCopy.port.deployToRemote(FAR)).failedStep).toBe("rsync");
    const noInstall = world((r) =>
      command(r).includes("install.sh") ? { exitCode: 1 } : { stdout: "verify-failed" },
    );
    expect(await noInstall.port.deployToRemote(FAR)).toEqual({
      ok: true,
      installWarn: true,
      verifiedVersion: null,
    });
    for (const w of [noFolder, noCopy, noInstall]) w.env.cleanup();
  });
});

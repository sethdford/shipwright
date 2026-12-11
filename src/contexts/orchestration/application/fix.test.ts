import { describe, expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import { createInMemoryDurability } from "../../../testing/in-memory-durability";
import type { FixPorts, OrchestrationFsPort } from "../fix-ports";
import { runFixCommand } from "./fix";

function makeMemFs(initial: Record<string, string>, dirs: string[]): OrchestrationFsPort {
  const files = new Map<string, string>(Object.entries(initial));
  const dirSet = new Set<string>(dirs);
  return {
    exists: (p) => files.has(p) || dirSet.has(p),
    isDir: (p) => dirSet.has(p),
    readText: (p) => {
      const v = files.get(p);
      return v === undefined ? err({ kind: "not_found", message: `missing ${p}` }) : ok(v);
    },
    writeText: (p, c) => {
      files.set(p, c);
      return ok(undefined);
    },
    appendText: (p, c) => {
      files.set(p, (files.get(p) ?? "") + c);
      return ok(undefined);
    },
    removeFile: (p) => {
      files.delete(p);
      return ok(undefined);
    },
    listDir: (d) =>
      [...files.keys()]
        .filter((k) => k.startsWith(`${d}/`) && !k.slice(d.length + 1).includes("/"))
        .map((k) => k.slice(d.length + 1)),
    mkdirp: (d) => {
      dirSet.add(d);
    },
    expandHome: (p) => (p.startsWith("~/") ? `/home/test/${p.slice(2)}` : p),
    basename: (p) => p.split("/").filter(Boolean).pop() ?? p,
    dirname: (p) => p.split("/").slice(0, -1).join("/") || "/",
    join: (...parts) => parts.join("/").replace(/\/+/g, "/"),
  };
}

function makeIo() {
  const out: string[] = [];
  const errLines: string[] = [];
  return {
    out,
    errLines,
    io: { out: (s: string) => out.push(s), err: (s: string) => errLines.push(s) },
  };
}

describe("runFixCommand", () => {
  test("dry-run prints plan without writing state", async () => {
    const fs = makeMemFs({}, ["/repos/api", "/repos/api/.git", "/home/.shipwright"]);
    const ports: FixPorts = {
      durability: createInMemoryDurability(() => 1_700_000_000_000),
      fs,
      runner: { runRepoFix: async () => ({ exitCode: 0, output: "" }) },
      now: () => 1_700_000_000_000,
      fixDir: "/home/.shipwright",
      eventsPath: "/home/.shipwright/events.jsonl",
    };
    const cap = makeIo();
    const rc = await runFixCommand(
      ["Update lodash!", "--repos", "/repos/api", "--dry-run"],
      ports,
      cap.io,
    );
    expect(rc).toBe(0);
    expect(cap.out.join("\n")).toContain("fix/update-lodash");
    expect(fs.listDir("/home/.shipwright")).toEqual([]);
  });

  test("executes pipelines, writes state & events, records PR url", async () => {
    const fs = makeMemFs({}, [
      "/repos/api",
      "/repos/api/.git",
      "/repos/web",
      "/repos/web/.git",
      "/home/.shipwright",
    ]);
    const durability = createInMemoryDurability(() => 1_700_000_000_000);
    const ports: FixPorts = {
      durability,
      fs,
      runner: {
        runRepoFix: async ({ repoPath }) => ({
          exitCode: repoPath.endsWith("api") ? 0 : 1,
          output: repoPath.endsWith("api") ? "https://github.com/t/api/pull/7\n" : "boom\n",
        }),
      },
      now: () => 1_700_000_000_000,
      fixDir: "/home/.shipwright",
      eventsPath: "/home/.shipwright/events.jsonl",
    };
    const cap = makeIo();
    const rc = await runFixCommand(
      ["Update deps", "--repos", "/repos/api,/repos/web"],
      ports,
      cap.io,
    );
    expect(rc).toBe(0);
    expect(cap.out.join("\n")).toContain("Fix Complete");
    expect(cap.out.join("\n")).toContain("Success: 1/2");
    const events = fs.readText("/home/.shipwright/events.jsonl");
    expect(events.ok && events.value).toContain("fix.started");
    expect(events.ok && events.value).toContain("fix.repo.started");
    expect(events.ok && events.value).toContain("fix.repo.completed");
    expect(events.ok && events.value).toContain("fix.completed");
    const state = fs.readText("/home/.shipwright/fix-1700000000.json");
    expect(state.ok && state.value).toContain("https://github.com/t/api/pull/7");
  });

  test("validation errors return exit 1", async () => {
    const fs = makeMemFs({}, ["/home/.shipwright"]);
    const ports: FixPorts = {
      durability: createInMemoryDurability(() => 1_700_000_000_000),
      fs,
      runner: { runRepoFix: async () => ({ exitCode: 0, output: "" }) },
      now: () => 1_700_000_000_000,
      fixDir: "/home/.shipwright",
      eventsPath: "/home/.shipwright/events.jsonl",
    };
    const c1 = makeIo();
    expect(await runFixCommand(["--repos", "/repos/api"], ports, c1.io)).toBe(1);
    expect(c1.errLines.join("\n")).toContain("Goal is required");

    const c2 = makeIo();
    expect(await runFixCommand(["Goal"], ports, c2.io)).toBe(1);
    expect(c2.errLines.join("\n")).toContain("No repos specified");

    const c3 = makeIo();
    expect(await runFixCommand(["Goal", "--repos-from", "/missing.txt"], ports, c3.io)).toBe(1);
    expect(c3.errLines.join("\n")).toContain("Repos file not found");
  });
});

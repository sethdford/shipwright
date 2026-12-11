import { describe, expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import { createInMemoryDurability } from "../../../testing/in-memory-durability";
import type { CiFileStore, CiPorts } from "../ci-ports";
import { runCiCommand } from "./ci";

function makeCiFs(initial: Record<string, string>): CiFileStore {
  const files = new Map<string, string>(Object.entries(initial));
  return {
    exists: (p) => files.has(p),
    readText: (p) => {
      const v = files.get(p);
      return v === undefined ? err({ kind: "not_found", message: p }) : ok(v);
    },
    writeText: (p, c) => {
      files.set(p, c);
      return ok(undefined);
    },
    listWorkflowFiles: (dir) =>
      [...files.keys()]
        .filter((k) => k.startsWith(`${dir}/`) && /\.ya?ml$/.test(k))
        .map((k) => k.slice(dir.length + 1)),
    basename: (p) => p.split("/").pop() ?? p,
    resolveCwd: (p) => (p.startsWith("/") ? p : `/cwd/${p}`),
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

describe("runCiCommand", () => {
  test("generate, validate, analyze, matrix, and runners work end to end", async () => {
    const fs = makeCiFs({
      "/cwd/.claude/pipeline-artifacts/composed-pipeline.json": JSON.stringify({
        stages: [
          { id: "build", enabled: true },
          { id: "test", enabled: true },
        ],
      }),
      "/repo/templates/ci/test-matrix.yml":
        "name: Matrix\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n",
      "/cwd/.github/workflows/test.yml":
        "name: Test\non:\n  push:\n    branches: [main]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - name: Run\n        run: npm test\n",
    });
    const ports: CiPorts = {
      durability: createInMemoryDurability(() => 1_700_000_000_000),
      fs,
      gitRemoteUrl: async () => "git@github.com:org/repo.git",
      appendEventLine: () => {},
      repoDir: "/repo",
      version: "4.1.0",
      now: () => 1_700_000_000_000,
    };
    const c1 = makeIo();
    expect(await runCiCommand(["generate"], ports, c1.io)).toBe(0);
    expect(fs.exists("/cwd/.github/workflows/shipwright-generated.yml")).toBe(true);

    const c2 = makeIo();
    expect(await runCiCommand(["validate", "/cwd/.github/workflows/test.yml"], ports, c2.io)).toBe(
      0,
    );
    expect(c2.out.join("\n")).toContain("valid");

    const c3 = makeIo();
    expect(await runCiCommand(["analyze", "/cwd/.github/workflows/test.yml"], ports, c3.io)).toBe(
      0,
    );
    expect(c3.out.join("\n")).toContain("Workflow Analysis");

    const c4 = makeIo();
    expect(
      await runCiCommand(["matrix", "/cwd/.github/workflows/test-matrix.yml"], ports, c4.io),
    ).toBe(0);
    expect(fs.exists("/cwd/.github/workflows/test-matrix.yml")).toBe(true);

    const c5 = makeIo();
    expect(await runCiCommand(["runners", "list"], ports, c5.io)).toBe(0);
    expect(c5.out.join("\n")).toContain("ubuntu-latest");

    const c6 = makeIo();
    expect(await runCiCommand(["version"], ports, c6.io)).toBe(0);
    expect(c6.out.join("\n")).toContain("shipwright ci v4.1.0");
  });
});

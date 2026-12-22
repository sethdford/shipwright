import { describe, expect, test } from "bun:test";
import type { EvidenceCollectorSpec } from "../domain/evidence";
import type { EvidenceHttpRequest, EvidencePort } from "../evidence-ports";
import { runSingleCollector } from "./evidence-collectors";

interface World {
  readonly files?: Record<string, string>;
  /** Exit code and output of a command, given the files as they are at that moment. */
  readonly shell?: (command: string, files: Map<string, string>) => [number, string];
  readonly http?: { status: number; body: string };
}

function world({ files = {}, shell = () => [0, ""], http }: World = {}) {
  const repo = new Map(Object.entries(files));
  const written = new Map<string, string>();
  const requests: EvidenceHttpRequest[] = [];
  const lines: string[] = [];
  const port: EvidencePort = {
    nowIso: () => "2026-01-01T00:00:00Z",
    nowEpochSec: () => 1,
    defaultDashboardPort: () => 8767,
    evidenceFilePath: (name) => name,
    manifestPath: () => "manifest.json",
    readPolicyText: async () => null,
    readEvidenceText: async (name) => written.get(name) ?? null,
    writeEvidenceText: async (name, text) => void written.set(name, text),
    readRepoFile: async (path) => repo.get(path) ?? null,
    writeRepoFile: async (path, text) => void repo.set(path, text),
    runShellCommand: async (command) => {
      const [exitCode, output] = shell(command, repo);
      return { exitCode, output, elapsedSec: 0 };
    },
    runHttpRequest: async (request) => {
      requests.push(request);
      return { status: 200, body: "", contentType: "", ...http };
    },
    captureArtifactFile: async () => null,
    emitEvent: async () => {},
  };
  const io = { out: (l: string) => void lines.push(l), err: (l: string) => void lines.push(l) };
  const run = (type: string, spec: Partial<EvidenceCollectorSpec> = {}) =>
    runSingleCollector({ name: "it", type, ...spec }, port, io);
  return { run, repo, written, requests, said: () => lines.join("\n") };
}

describe("the mutation collector", () => {
  const files = { "a.sh": "[ $1 -gt 0 ] && exit 0", "b.sh": "echo hi" };
  const spec = { testCommand: "test", targetFiles: "a.sh\n b.sh \ngone.sh\n" };

  test("runs the tests on each changed file, and puts the file back", async () => {
    const seen: string[] = [];
    const w = world({
      files,
      shell: (_command, repo) => {
        const text = repo.get("a.sh") ?? "";
        seen.push(text);
        return [text.includes("exit 1") ? 1 : 0, ""];
      },
    });
    const record = await w.run("mutation", { ...spec, mutationThreshold: 50 });
    expect(seen).toEqual([files["a.sh"], "[ $1 -lt 0 ] && exit 0", "[ $1 -gt 0 ] && exit 1"]);
    expect(record?.details).toMatchObject({
      total_mutants: 2,
      killed_mutants: 1,
      mutation_score: 50,
    });
    expect(record?.passed).toBe(true);
    expect(w.repo.get("a.sh")).toBe(files["a.sh"]);
    expect((await w.run("mutation", spec))?.passed).toBe(false);
  });

  test("tests that already fail prove nothing", async () => {
    const w = world({ files, shell: () => [1, "broken"] });
    const record = await w.run("mutation", spec);
    expect(record?.passed).toBe(false);
    expect(record?.details.error).toBe("the tests fail before any change");
  });

  test("the file is put back even when a run breaks", async () => {
    let runs = 0;
    const w = world({
      files,
      shell: () => {
        if (runs++ > 0) throw new Error("boom");
        return [0, ""];
      },
    });
    await expect(w.run("mutation", spec)).rejects.toThrow("boom");
    expect(w.repo.get("a.sh")).toBe(files["a.sh"]);
  });

  test("nothing to change is not a pass", async () => {
    const w = world({ files });
    expect((await w.run("mutation", { ...spec, targetFiles: "b.sh" }))?.passed).toBe(false);
    expect((await w.run("mutation"))?.details.error).toContain("required");
  });
});

describe("the web collectors", () => {
  test("a page passes with any good status, an API only with the one expected", async () => {
    const w = world({ http: { status: 301, body: "<title>x</title>" } });
    const page = await w.run("browser", { assertions: ["page-title-visible"] });
    expect(page?.passed).toBe(true);
    expect(w.requests[0]).toMatchObject({ url: "http://localhost:8767/", method: "GET" });
    expect((await w.run("api", { url: "http://x/y" }))?.passed).toBe(false);
    expect((await w.run("api", { url: "http://x/y", expectedStatus: 301 }))?.passed).toBe(true);
    await w.run("webhook", { baseUrl: "http://z", entrypoint: "/hook", body: "{}" });
    expect(w.requests.at(-1)).toMatchObject({ url: "http://z/hook", method: "POST" });
  });

  test("an assertion that is not met fails the check and is named", async () => {
    const w = world({ http: { status: 200, body: "{}" } });
    const record = await w.run("api", { assertions: ["valid-json", "all-good"] });
    expect(record?.passed).toBe(false);
    expect(record?.details.assertion_failures).toBe(1);
    expect(w.said()).toContain("'all-good' not satisfied");
  });
});

describe("the command collectors", () => {
  test("a command passes with the exit code that is expected", async () => {
    const w = world({ shell: (command) => [command === "no" ? 3 : 0, "{}"] });
    expect((await w.run("cli", { command: "yes" }))?.passed).toBe(true);
    expect((await w.run("database", { command: "no" }))?.passed).toBe(false);
    expect((await w.run("custom", { command: "no", expectedExitCode: 3 }))?.passed).toBe(true);
    expect((await w.run("cli"))?.details.error).toBe("no command specified");
    expect(JSON.parse(w.written.get("it.json") ?? "").passed).toBe(false);
  });

  test("a property must hold every time, and the exceptions are kept", async () => {
    let n = 0;
    const w = world({ shell: () => (n++ === 2 ? [1, "x=3"] : [0, ""]) });
    const record = await w.run("property", { propertyCommand: "p", iterations: 5 });
    expect(record?.passed).toBe(false);
    expect(record?.details).toMatchObject({
      passed_count: 4,
      counterexamples: [{ iteration: 2, output: "x=3" }],
    });
    expect((await w.run("property", { propertyCommand: "p", iterations: 2 }))?.passed).toBe(true);
    expect((await w.run("property"))?.passed).toBe(false);
  });

  test("an invariant holds or does not", async () => {
    const w = world({ shell: (command) => [command === "holds" ? 0 : 1, ""] });
    const good = await w.run("invariant", { checkCommand: "holds", invariantName: "sorted" });
    expect(good?.passed).toBe(true);
    expect(good?.details.invariant_name).toBe("sorted");
    expect((await w.run("invariant", { checkCommand: "not" }))?.passed).toBe(false);
    expect((await w.run("invariant"))?.passed).toBe(false);
  });

  test("a type that nobody knows is skipped, and said", async () => {
    const w = world();
    expect(await w.run("magic")).toBeNull();
    expect(w.said()).toContain("Unknown collector type: magic");
  });
});

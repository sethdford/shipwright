import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import type { ReviewCheckRun } from "../../contexts/quality";
import { type AdapterWorld, adapterWorld } from "../../testing/adapter-world";
import { commitAll, gitIn, isolatedRunner } from "../../testing/git-fixture";
import { FetchBrowserHttpProbe } from "./fetch-http-probe";
import { FsArchitecturePort } from "./fs-architecture-port";
import { buildEvidencePort, FsEvidencePort } from "./fs-evidence-port";
import { FsMutationPort } from "./fs-mutation-port";
import { GhReviewRerunPort } from "./gh-review-rerun-port";

let world: AdapterWorld;
const cwd = () => world.path("repo");
const env = () => ({ HOME: world.env.home, PATH: "/usr/bin:/bin" });

beforeEach(() => {
  world = adapterWorld();
  world.file("repo/README.md", "# Hello\n");
});
afterEach(() => world.env.cleanup());

describe("the architecture model", () => {
  const port = () => new FsArchitecturePort(world.runner, world.durability, env(), cwd);

  test("is off until the project turns it on", async () => {
    expect(await port().isEnabled()).toBe(false);
    world.file("repo/.claude/daemon-config.json", "broken");
    expect(await port().isEnabled()).toBe(false);
    const on = '{"intelligence":{"architecture_enabled":true}}';
    world.file("repo/.claude/daemon-config.json", on);
    expect(await port().isEnabled()).toBe(true);
    expect(await port().isEnabled(world.path("other"))).toBe(false);
  });

  test("scans source files, the first manifest and the start of the readme", async () => {
    world.file("repo/src/a.ts", "");
    world.file("repo/src/data.csv", "");
    world.file("repo/node_modules/x/index.js", "");
    world.file("repo/1/2/3/4/deep.ts", "");
    world.file("repo/go.mod", "module x\n");
    expect(await port().scanRepo()).toEqual({
      files: ["src/a.ts"],
      manifestName: "go.mod",
      manifestText: "module x\n",
      readmeText: "# Hello\n",
    });
    for (let i = 0; i < 60; i++) world.file(`repo/src/many/${i}.ts`, "");
    expect((await port().scanRepo()).files).toHaveLength(50);
    expect(await port().scanRepo(world.path("none"))).toEqual({
      files: [],
      manifestName: null,
      manifestText: null,
      readmeText: null,
    });
  });

  test("each repository has a model of its own, found by its remote", async () => {
    const local = await port().defaultModelPath();
    world.state.answer = () => ({ stdout: "git@github.com:a/b.git\n" });
    const remote = await port().defaultModelPath();
    expect(remote).not.toBe(local);
    world.state.answer = () => {
      throw new Error("no git");
    };
    expect(await port().defaultModelPath()).toBe(local);
    expect(await port().readModel(remote)).toBeNull();
    await port().writeModel(remote, "broken");
    expect(await port().readModel(remote)).toBeNull();
    await port().writeModel(remote, '{"layers":[]}');
    expect(await port().readModel(remote)).toMatchObject({ layers: [] });
  });

  test("events are added to the file and to the journal", async () => {
    for (const n of [1, 2]) {
      await port().emitArchitectureEvent("architecture.built", port().nowIso(), { n }, `${n}\n`);
    }
    expect(readFileSync(`${world.env.stateDir}/events.jsonl`, "utf8")).toBe("1\n2\n");
    const entries = await world.durability.journal.read("quality:architecture");
    expect(entries.ok && entries.value.map((e) => e.data)).toEqual([{ n: 1 }, { n: 2 }]);
  });
});

describe("evidence", () => {
  const port = () => new FsEvidencePort(world.runner, world.durability, env(), cwd);

  test("a command runs in the repository without credentials, and its time is limited", async () => {
    const real = buildEvidencePort({ ...env(), GH_TOKEN: "secret" }, world.durability, cwd);
    const ran = await real.runShellCommand('cat README.md; echo "[$GH_TOKEN]"; exit 3', 20);
    expect(ran.exitCode).toBe(3);
    expect(ran.output).toContain("# Hello");
    expect(ran.output).toContain("[]");
    world.state.answer = () => ({ exitCode: 0, timedOut: true });
    expect((await port().runShellCommand("sleep 9", 0)).exitCode).toBe(124);
    expect(world.ran[0]?.timeoutMs).toBe(1000);
  });

  test("a web request keeps every value as one word, and tells what came back", async () => {
    world.state.answer = () => ({ stdout: '{"ok":true}\n__SW_HTTP_STATUS__:201' });
    const request = { url: "http://x/", timeoutSec: 5, headers: { "X-A": "b c" }, body: "{}" };
    expect(await port().runHttpRequest({ ...request, method: "POST" })).toEqual({
      status: 201,
      body: '{"ok":true}',
      contentType: "",
    });
    expect(world.ran[0]?.argv).toEqual(expect.arrayContaining(["X-A: b c", "-d", "{}"]));
    await port().runHttpRequest({ ...request, method: "GET" });
    expect(world.ran[1]?.argv).not.toContain("-d");
    world.state.answer = () => ({ stdout: "no marker" });
    expect(await port().runHttpRequest({ ...request, method: "GET" })).toMatchObject({ status: 0 });
    world.state.answer = () => ({ exitCode: 7 });
    expect(await port().runHttpRequest({ ...request, method: "GET" })).toMatchObject({ body: "" });
  });

  test("what is captured is copied with its hash, and files keep their mode", async () => {
    world.file("repo/shot.txt", "pixels");
    const kept = await port().captureArtifactFile("one.txt", "shot.txt");
    expect(readFileSync(kept?.destPath ?? "", "utf8")).toBe("pixels");
    expect(kept?.sha256).toBe(new Bun.CryptoHasher("sha256").update("pixels").digest("hex"));
    expect(await port().captureArtifactFile("two.txt", "none.txt")).toBeNull();
    const script = world.file("repo/run.sh", "one", 0o755);
    await port().writeRepoFile("run.sh", "two");
    expect(await port().readRepoFile(script)).toBe("two");
    expect(statSync(script).mode & 0o777).toBe(0o755);
    expect(await port().readRepoFile("none")).toBeNull();
    await port().writeEvidenceText("a.json", "{}");
    expect(await port().readEvidenceText("a.json")).toBe("{}");
    expect(existsSync(port().evidenceFilePath("a"))).toBe(true);
    expect(await port().readEvidenceText("b.json")).toBeNull();
    expect(await port().readPolicyText()).toBeNull();
    await port().emitEvent("evidence.captured", { name: "a" });
    const entries = await world.durability.journal.read("quality:evidence:events");
    expect(entries.ok && entries.value.map((e) => e.data)).toEqual([{ name: "a" }]);
  });
});

test("the web probe reports status, type and hash of the answer", async () => {
  const server = Bun.serve({ port: 0, fetch: () => new Response("hi", { status: 418 }) });
  const seen = await new FetchBrowserHttpProbe().fetchUrl(server.url.href);
  await server.stop(true);
  expect(seen).toMatchObject({ status: 418, body: "hi" });
  expect(seen.sha256).toBe(new Bun.CryptoHasher("sha256").update("hi").digest("hex"));
});

test("mutation testing reads the real diff and runs the real tests", async () => {
  const git = isolatedRunner(() => world.env);
  await gitIn(git, cwd(), "init", "-q", "-b", "main");
  await commitAll(git, cwd(), "one");
  const port = new FsMutationPort(cwd, world.durability);
  port.writeTextFile(world.path("repo/README.md"), "# Changed\n");
  expect(await port.gitDiff("HEAD")).toContain("+# Changed");
  expect(await port.gitDiff("no-such-branch")).toBeNull();
  expect(port.readTextFile(world.path("repo/README.md"))).toBe("# Changed\n");
  expect(port.readTextFile(world.path("none"))).toBeNull();
  const grep = (word: string) => port.runTest(["grep", "-q", word, "README.md"], 5_000);
  expect(await grep("Changed")).toMatchObject({ passed: true, timedOut: false });
  expect(await grep("Hello")).toMatchObject({ passed: false, timedOut: false });
  expect(await port.runTest(["sleep", "9"], 50)).toMatchObject({ passed: false, timedOut: true });
});

describe("asking for a review again", () => {
  const port = () => new GhReviewRerunPort(world.runner, world.durability, env(), cwd);
  const run: ReviewCheckRun = { name: "review", status: "completed", conclusion: "success" };

  test("the project policy sets marker and time, and broken policies do not count", async () => {
    expect(await port().readPolicyTimeoutMinutes(9)).toBe(9);
    world.file("repo/config/policy.json", "broken");
    const usual = await port().readPolicyRerunMarker();
    const agent = { rerunMarker: "<!-- mine -->", timeoutMinutes: 3 };
    world.file("repo/config/policy.json", JSON.stringify({ codeReviewAgent: agent }));
    expect(usual).not.toBe(agent.rerunMarker);
    expect(await port().readPolicyRerunMarker()).toBe(agent.rerunMarker);
    expect(await port().readPolicyTimeoutMinutes(9)).toBe(3);
  });

  test("reads the pull request, and an answer that is missing stays missing", async () => {
    world.state.answer = ({ argv }) => ({
      stdout: argv.includes("api") ? JSON.stringify({ check_runs: [run] }) : "answer\n",
    });
    expect(await port().getPrHeadSha("5")).toBe("answer");
    expect(await port().getRepoNameWithOwner()).toBe("answer");
    expect(await port().listPrCommentBodies("5")).toEqual(["answer\n"]);
    expect(await port().listReviewCheckRuns("a/b", "abc")).toEqual([run]);
    expect(world.typed().at(-1)).toBe("gh api repos/a/b/commits/abc/check-runs");
    world.state.answer = () => ({ stdout: "not json" });
    expect(await port().listReviewCheckRuns("a/b", "abc")).toEqual([]);
    world.state.answer = () => ({ exitCode: 1, stdout: "answer" });
    expect(await port().getPrHeadSha("5")).toBeNull();
    expect(await port().getRepoNameWithOwner()).toBeNull();
    expect(await port().listPrCommentBodies("5")).toEqual([]);
    expect(await port().listReviewCheckRuns("a/b", "abc")).toEqual([]);
    world.state.answer = () => {
      throw new Error("no gh");
    };
    expect(await port().getPrHeadSha("5")).toBeNull();
  });

  test("a comment needs a real pull request number", async () => {
    expect(await port().postPrComment("x", "abc", "again")).toBe(false);
    expect(await port().postPrComment("0", "abc", "again")).toBe(false);
    expect(world.ran).toEqual([]);
    await port().recordRerunEvent("5", "abc", "bot");
    const entries = await world.durability.journal.read("quality:review-rerun");
    expect(entries.ok && entries.value.map((e) => e.type)).toEqual(["review.rerun_requested"]);
  });
});

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ReviewCheckRun } from "../../contexts/quality";
import { type AdapterWorld, adapterWorld } from "../../testing/adapter-world";
import { commitAll, gitIn, isolatedRunner } from "../../testing/git-fixture";
import { FetchBrowserHttpProbe } from "./fetch-http-probe";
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

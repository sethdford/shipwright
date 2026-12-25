import { describe, expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import { createFakeDaemonPorts } from "../../../testing/fake-daemon-ports";
import { createInMemoryDurability } from "../../../testing/in-memory-durability";
import type { JobPollResult } from "../daemon-ports";
import { type DaemonConfig, DEFAULT_DAEMON_CONFIG } from "../domain/daemon-config";
import { orgProblem, workOfOrg } from "./daemon-org";
import { repoScoped } from "./repo-scope";

const DONE: JobPollResult = { state: "exited", exitCode: 0, logTail: "" };
const FAILED: JobPollResult = { state: "exited", exitCode: 1, logTail: "" };

/** An organization whose repositories have these open issues, and its daemon. */
function organization(
  issues: Readonly<Record<string, readonly number[]>>,
  settings: Partial<DaemonConfig> = {},
) {
  const store = createInMemoryDurability(() => 1_000_000);
  const daemon = createFakeDaemonPorts({ durability: store });
  const lines: string[] = [];
  const repos = Object.entries(issues).map(([name, numbers]) => {
    const fake = createFakeDaemonPorts({ durability: repoScoped(store, name) });
    fake.controls.openIssues = numbers.map((number) => ({
      ...{ number, title: `${name}#${number}`, body: "" },
      labels: ["shipwright"],
    }));
    fake.controls.queued = numbers;
    return { name, ...fake };
  });
  const opened: string[] = [];
  daemon.controls.org = {
    withWork: async () => ok(repos.map(({ name }) => name)),
    cloned: async () => [],
    open: async (repo) => {
      opened.push(repo);
      const found = repos.find(({ name }) => name === repo);
      if (!found) return err({ kind: "failed", message: "no access" });
      return ok({ ports: found.ports, baseBranch: "trunk" });
    },
  };
  const config = { ...DEFAULT_DAEMON_CONFIG, watchMode: "org", org: "acme", ...settings } as const;
  const onLog = (line: string) => lines.push(line);
  const work = workOfOrg(daemon.ports, config, { noGithub: false, onLog });
  const started = () => repos.flatMap((r) => r.controls.spawned.map((s) => s.title));
  const end = (title: string, how = DONE) => {
    const [name, issue] = title.split("#");
    const repo = repos.find((r) => r.name === name);
    repo?.controls.pollResults.set(Number(issue), how);
    if (repo) repo.controls.openIssues = [];
  };
  return { daemon, work, repos, opened, lines, started, end };
}

describe("one daemon for an organization", () => {
  test("shares its limit, and no repository waits behind the queue of another", async () => {
    const issues = { "acme/api": [1, 2, 3], "acme/web": [1] };
    const { work, started, end, repos } = organization(issues, { maxParallel: 2 });
    await work.cycle();
    expect(started()).toEqual(["acme/api#1", "acme/web#1"]);
    expect(work.active()).toBe(2);
    await work.cycle();
    expect(work.active()).toBe(2);
    end("acme/web#1");
    expect(await work.cycle()).toBe(1);
    expect(started()).toEqual(["acme/api#1", "acme/api#2", "acme/web#1"]);
    expect(repos[0]?.controls.spawned[0]?.baseBranch).toBe("trunk");
  });

  test("works only where the filter fits the whole name", async () => {
    const issues = { "acme/api-v1": [1], "acme/old-api-v1": [1], "acme/Web": [1] };
    const { work, opened } = organization(issues, { repoFilter: "api-.*|web" });
    await work.cycle();
    expect(opened).toEqual(["acme/api-v1", "acme/Web"]);
  });

  test("goes back to a clone in which an earlier daemon left a run", async () => {
    const { daemon, work, opened } = organization({ "acme/api": [] });
    const { org } = daemon.controls;
    daemon.controls.org = {
      ...org,
      withWork: async () => ok([]),
      cloned: async () => ["acme/api"],
    };
    await work.cycle();
    await work.cycle();
    expect(opened).toEqual(["acme/api"]);
  });

  test("says which repository it can't get, and tries it again later, not at every look", async () => {
    const { daemon, work, opened, lines, started } = organization({ "acme/api": [1] });
    const { org } = daemon.controls;
    daemon.controls.org = { ...org, withWork: async () => ok(["acme/secret", "acme/api"]) };
    await work.cycle();
    await work.cycle();
    expect(opened).toEqual(["acme/secret", "acme/api"]);
    expect(lines).toContain("acme/secret: could not get its code: no access");
    expect(started()).toEqual(["acme/api#1"]);
    daemon.controls.nowMs += 11 * 60_000;
    await work.cycle();
    expect(opened).toHaveLength(3);
  });

  test("keeps running jobs and asks less often while GitHub does not answer", async () => {
    const { daemon, work, end } = organization({ "acme/api": [1] });
    await work.cycle();
    let asked = 0;
    daemon.controls.org.withWork = async () => {
      asked += 1;
      return err({ kind: "transient", message: "rate limit" });
    };
    for (let i = 0; i < 6; i++) await work.cycle();
    expect(asked).toBeLessThan(6);
    end("acme/api#1");
    expect(await work.cycle()).toBe(1);
  });

  test("failures in a row count together, whichever repositories they happen in", async () => {
    const issues = { "acme/a": [1], "acme/b": [1], "acme/c": [1] };
    const { work, end, repos } = organization(issues, { maxParallel: 3, maxRetries: 0 });
    await work.cycle();
    for (const { name } of repos) end(`${name}#1`, FAILED);
    await work.cycle();
    const flags = await Promise.all(repos.map(({ ports }) => ports.safety.pauseFlag.read()));
    expect(flags.filter((flag) => flag.ok && flag.value !== null)).toHaveLength(1);
  });

  test("an urgent issue starts first, and has a place of its own", async () => {
    const issues = { "acme/api": [1], "acme/web": [1], "acme/ops": [1] };
    const lane = { maxParallel: 1, priorityLane: true };
    const { work, repos, started } = organization(issues, lane);
    const urgent = repos[2]?.controls;
    if (urgent) {
      urgent.openIssues = urgent.openIssues.map((i) => ({ ...i, labels: ["shipwright", "p0"] }));
    }
    await work.cycle();
    expect(started()).toEqual(["acme/ops#1"]);
  });

  test("gives its jobs back when it stops", async () => {
    const { work, repos } = organization({ "acme/api": [1], "acme/web": [1] });
    await work.cycle();
    await work.close();
    expect(work.active()).toBe(0);
    for (const { controls } of repos) expect(controls.cleanedWorktrees).toHaveLength(1);
  });
});

test("the settings have to name an organization, and a filter that can be read", () => {
  const { ports } = createFakeDaemonPorts();
  const problem = (more: Partial<DaemonConfig>, noGithub = false) =>
    orgProblem(ports, { ...DEFAULT_DAEMON_CONFIG, watchMode: "org", ...more }, { noGithub });
  expect(problem({})).toContain('"org"');
  expect(problem({ org: "--state" })).toContain('"org"');
  expect(problem({ org: "acme", repoFilter: "(" })).toContain("repo_filter");
  expect(problem({ org: "acme" }, true)).toContain("GitHub");
  expect(problem({ org: "acme", repoFilter: "api-.*" })).toBeNull();
});

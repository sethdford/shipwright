import { describe, expect, test } from "bun:test";
import { type FakeAnswer, fakeWorkspace } from "../../../testing/fake-workspace";
import { runDeploy } from "./deploy";

const LIST = [
  { id: 5, ref: "v5", environment: "production", description: "now" },
  { id: 4, ref: "v5", environment: "production" },
  { id: 3, ref: "v4", environment: "production" },
  { id: 2, ref: "v3", environment: "production" },
  { id: 1, ref: "s1", environment: "staging" },
];
const STATUSES: Record<string, string> = {
  "3": '[{"state":"failure"}]',
  "2": '[{"state":"inactive"},{"state":"success"}]',
};

function world(list: unknown = LIST, env: Record<string, string> = {}, remote = "") {
  const w = fakeWorkspace({
    env,
    answer: (argv): FakeAnswer => {
      if (argv[0] === "git") return remote ? { stdout: remote } : { exitCode: 2 };
      const path = argv[2] ?? "";
      const statuses = /deployments\/(\d+)\/statuses$/.exec(path)?.[1];
      if (statuses) return { stdout: STATUSES[statuses] ?? "oops" };
      return list === null ? { exitCode: 1 } : { stdout: JSON.stringify(list) };
    },
  });
  return { ...w, run: (...args: string[]) => runDeploy(args, w.ws, w.io) };
}

describe("deploy", () => {
  test("a rollback goes to the last other version that worked", async () => {
    const w = world();
    expect(await w.run("plan-rollback", "o", "r")).toBe(0);
    const plan = JSON.parse(w.output());
    expect(plan.current.ref).toBe("v5");
    expect(plan.target.ref).toBe("v3");
  });

  test("without a version that worked there is no plan", async () => {
    const w = world(LIST.slice(0, 3));
    expect(await w.run("plan-rollback", "o", "r")).toBe(0);
    expect(w.output()).toBe("{}");
    expect(w.errors()).toContain("no older deployment to production");
    expect(await w.run("plan-rollback", "o", "r", "staging")).toBe(0);
    expect(w.output()).toBe("{}");
  });

  test("list and latest, for the repository of the origin remote", async () => {
    const w = world(LIST, {}, "git@github.com:acme/app.git\n");
    expect(await w.run("list", "--table")).toBe(0);
    expect(w.output()).toContain("5\tproduction\tv5\tnow");
    expect(w.ran).toContainEqual(["gh", "api", "repos/acme/app/deployments"]);
    expect(await w.run("list", "o", "r", "blue green")).toBe(0);
    expect(w.ran.at(-1)?.[2]).toBe("repos/o/r/deployments?environment=blue%20green");
    w.output();
    expect(await w.run("latest")).toBe(0);
    expect(JSON.parse(w.output()).id).toBe(5);
    const empty = world([]);
    await empty.run("list", "o", "r", "--table");
    await empty.run("latest", "o", "r");
    expect(empty.output()).toBe("No deployments found.\n{}");
  });

  test("no answer is an error, not an empty list", async () => {
    const cases: [ReturnType<typeof world>, string[], string][] = [
      [world(null), ["list", "o", "r"], "GitHub did not answer for o/r"],
      [world({ message: "Not Found" }), ["list", "o", "r"], "GitHub did not answer for o/r"],
      [world(LIST), ["latest"], "no repository given"],
      [world(LIST, { NO_GITHUB: "1" }), ["latest"], "NO_GITHUB is set"],
    ];
    for (const [w, args, reason] of cases) {
      expect(await w.run(...args)).toBe(1);
      expect(w.errors()).toContain(reason);
    }
  });

  test("record keeps a deployment that status shows", async () => {
    const w = world();
    await w.run("status");
    expect(w.output()).toBe('{"status":"none"}');
    expect(await w.run("record", "7", "production", "v7", "success")).toBe(0);
    w.output();
    await w.run("status");
    expect(JSON.parse(w.output())).toMatchObject({ deploy_id: "7", ref: "v7", state: "success" });
    expect(await w.run("record", "7", "production", "v7", "great")).toBe(1);
    expect(await w.run("record", "7")).toBe(1);
  });

  test("help and an unknown word", async () => {
    const w = world();
    expect(await w.run()).toBe(0);
    expect(w.output()).toContain("USAGE");
    expect(await w.run("undo")).toBe(1);
  });
});

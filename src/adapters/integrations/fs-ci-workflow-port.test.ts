import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readdirSync } from "node:fs";
import { type AdapterWorld, adapterWorld } from "../../testing/adapter-world";
import { FsCiWorkflowPort } from "./fs-ci-workflow-port";

let world: AdapterWorld;
const port = () =>
  new FsCiWorkflowPort(world.durability, world.runner, world.path("sw"), () => world.path("repo"));

beforeEach(() => {
  world = adapterWorld();
});
afterEach(() => world.env.cleanup());

test("writes a workflow as a whole, with its folders, and reads it back", async () => {
  const path = ".github/workflows/ci.yml";
  expect(await port().readFile(path)).toMatchObject({ ok: false, error: { kind: "not_found" } });
  expect((await port().writeFile(path, "on: push\n")).ok).toBe(true);
  expect(await port().readFile(path)).toEqual({ ok: true, value: "on: push\n" });
  expect(await port().readFile(world.path("repo", path))).toMatchObject({ ok: true });
  expect(readdirSync(world.path("repo/.github/workflows"))).toEqual(["ci.yml"]);
});

test("says what went wrong when a path is a folder or a file is in the way", async () => {
  mkdirSync(world.path("repo/folder"), { recursive: true });
  world.file("repo/file", "");
  expect(await port().readFile("folder")).toMatchObject({ ok: false, error: { kind: "failed" } });
  expect(await port().writeFile("file/ci.yml", "x")).toMatchObject({
    ok: false,
    error: { kind: "failed" },
  });
});

test("templates come from shipwright, not from the project", async () => {
  world.file("sw/templates/ci/node.yml", "node");
  world.file("repo/templates/ci/node.yml", "other");
  mkdirSync(world.path("sw/templates/folder"));
  expect(await port().readTemplate("ci/node.yml")).toEqual({ ok: true, value: "node" });
  expect(await port().readTemplate("ci/none.yml")).toMatchObject({ error: { kind: "not_found" } });
  expect(await port().readTemplate("folder")).toMatchObject({ error: { kind: "failed" } });
});

test("lists only workflows that can be read", async () => {
  expect(await port().listWorkflowContents("wf")).toEqual([]);
  world.file("repo/wf/a.yml", "a");
  world.file("repo/wf/b.yaml", "b");
  world.file("repo/wf/c.txt", "c");
  mkdirSync(world.path("repo/wf/d.yml"));
  expect([...(await port().listWorkflowContents("wf"))].sort()).toEqual(["a", "b"]);
});

test("asks git for the remote, and records what it did", async () => {
  world.state.answer = () => ({ stdout: "git@github.com:a/b.git\n" });
  expect(await port().getRemoteUrl(".")).toBe("git@github.com:a/b.git");
  world.state.answer = () => ({ exitCode: 1 });
  expect(await port().getRemoteUrl(".")).toBeNull();
  await port().recordEvent("ci.generated", { path: "ci.yml" });
  const entries = await world.durability.journal.read("integrations:ci:events");
  expect(entries.ok && entries.value.map((e) => e.data)).toEqual([{ path: "ci.yml" }]);
});

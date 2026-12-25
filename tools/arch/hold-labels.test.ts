import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { createTestEnv } from "../../src/testing/test-env";

// The labels that hold an issue (ADR-0007) did not exist in the repository, and GitHub refuses to add
// such a label: the sweep failed, and the watchdog would not have stopped a silent run.
const REPO = fileURLToPath(new URL("../../", import.meta.url));
const ACTION = "./.github/actions/hold-labels";
const HOLDS = /--add-label "?(shipwright-(?:stuck|failed|infra-issue))/g;

type Step = { readonly name?: string; readonly run?: string; readonly uses?: string };
type Job = { readonly steps?: readonly Step[] };
const read = (path: string) => parse(readFileSync(join(REPO, path), "utf8"));
const action: readonly Step[] = read(".github/actions/hold-labels/action.yml").runs.steps;
const jobs = readdirSync(join(REPO, ".github/workflows"))
  .filter((file) => file.endsWith(".yml"))
  .sort()
  .flatMap((file) => {
    const found = Object.entries<Job>(read(`.github/workflows/${file}`).jobs ?? {});
    return found.map(([id, job]) => ({ id: `${file}:${id}`, steps: job.steps ?? [] }));
  });

/** Runs a step's script with a `gh` that has the labels `have`; returns what it wrote. */
function run(script: string, have: readonly string[] | null, refuses = false) {
  const env = createTestEnv();
  try {
    const at = (path: string) => join(env.root, path);
    mkdirSync(at("bin"));
    const list = have === null ? "exit 1" : `printf '%s\\n' ${have.join(" ")}; exit 0`;
    const gh = `if [[ "$1 $2" == "label list" ]]; then ${list}; fi\necho "$1 $2 $3" >> "$CALLS"; exit ${refuses ? 1 : 0}`;
    writeFileSync(at("bin/gh"), `#!/usr/bin/env bash\n${gh}\n`);
    chmodSync(at("bin/gh"), 0o755);
    writeFileSync(at("calls"), "");
    writeFileSync(at("step.sh"), script);
    const done = Bun.spawnSync(["bash", "-eo", "pipefail", at("step.sh")], {
      cwd: env.root,
      env: {
        PATH: `${at("bin")}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin`,
        CALLS: at("calls"),
        GITHUB_REPOSITORY: "o/r",
      },
    });
    const calls = readFileSync(at("calls"), "utf8").split("\n").filter(Boolean);
    return { code: done.exitCode, calls, out: done.stdout.toString() };
  } finally {
    env.cleanup();
  }
}

describe("the action that creates the hold labels", () => {
  const script = action[0]?.run ?? "";

  test("creates the ones that are missing, and only those", () => {
    expect(run(script, ["bug", "Shipwright-Failed"])).toMatchObject({
      code: 0,
      calls: ["label create shipwright-stuck", "label create shipwright-infra-issue"],
    });
    const all = ["shipwright-stuck", "shipwright-failed", "shipwright-infra-issue"];
    expect(run(script, all).calls).toEqual([]);
  });

  test("a failure is a warning: the step that adds the label fails by itself", () => {
    const unread = run(script, null);
    expect(unread).toMatchObject({ code: 0, calls: [] });
    expect(unread.out).toContain("::warning::cannot list the labels");
    const refused = run(script, ["bug"], true);
    expect(refused.code).toBe(0);
    expect(refused.out.match(/::warning::cannot create the label/g)).toHaveLength(3);
  });
});

test("every job that holds an issue creates the labels first and checks that it worked", () => {
  const holding = jobs.filter((job) => job.steps.some((step) => step.run?.match(HOLDS)));
  expect(holding.map((job) => job.id)).toEqual([
    "shipwright-auto-retry.yml:auto-retry",
    "shipwright-pipeline.yml:pipeline",
    "shipwright-sweep.yml:sweep",
    "shipwright-watchdog.yml:watchdog",
  ]);
  for (const { id, steps } of holding) {
    const created = steps.findIndex((step) => step.uses === ACTION);
    const first = steps.findIndex((step) => step.run?.match(HOLDS));
    expect({ id, inOrder: created !== -1 && created < first }).toEqual({ id, inOrder: true });
    for (const { run: script = "" } of steps) {
      for (const [added = ""] of script.matchAll(HOLDS)) {
        const line = script.split("\n").find((l) => l.includes(added)) ?? "";
        expect(line).toMatch(/^\s*(if|\|\|) ! gh issue edit .*; then$/);
      }
    }
  }
});

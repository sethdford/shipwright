import { describe, expect, test } from "bun:test";
import { type FakeAnswer, fakeWorkspace } from "../../../testing/fake-workspace";
import { runGithubQuery } from "./github";

type Answers = Readonly<Record<string, FakeAnswer>>;
const json = (value: unknown): FakeAnswer => ({ stdout: JSON.stringify(value) });
const refused = (stderr: string): FakeAnswer => ({ exitCode: 1, stderr });

function setup(answers: Answers = {}, env = {}) {
  const world = fakeWorkspace({
    env,
    answer: (argv) => {
      if (argv[0] === "git") return { stdout: "git@github.com:acme/calc.git\n" };
      const call = argv.slice(2).join(" ");
      const key = Object.keys(answers).find((part) => call.includes(part));
      return key !== undefined ? answers[key] : refused("gh: Not Found (HTTP 404)");
    },
  });
  return { ...world, run: (...args: string[]) => runGithubQuery(args, world.ws, world.io) };
}

const commit = (name: string, date: string) => ({
  sha: "abcdef123",
  commit: { message: "Fix\n\nmore", author: { name, date } },
});

describe("shipwright github", () => {
  test("asks about the repository of the origin remote, or the one that is named", async () => {
    const { run, ran, output } = setup({ alerts: json([]) });
    expect(await run("detect-repo")).toBe(0);
    expect(output()).toBe("acme/calc");
    await run("security");
    await run("security", "other", "repo");
    const asked = ran.filter(([program]) => program === "gh").map((argv) => argv[2]);
    expect(asked[0]).toStartWith("repos/acme/calc/code-scanning/");
    expect(asked[1]).toStartWith("repos/other/repo/code-scanning/");
  });

  test("a refusal is an error for every question, never an empty answer", async () => {
    const { run, output, errors } = setup({ "": refused("HTTP 401: Bad credentials") });
    for (const question of [
      ["context"],
      ["contributors"],
      ["codeowners"],
      ["protection"],
      ["security"],
      ["dependabot"],
      ["actions"],
      ["history", "a.ts"],
      ["blame", "a.ts"],
      ["frequency", "a.ts"],
      ["similar", "add"],
    ]) {
      expect(await run(...question)).toBe(1);
      expect(output()).toBe("");
      expect(errors()).toContain("Bad credentials");
    }
  });

  test("an answer that is not what GitHub promises is an error too", async () => {
    for (const stdout of ["null", "<html>", '{"items":7}']) {
      const { run, errors } = setup({ "": { stdout } });
      expect(await run("similar", "add")).toBe(1);
      expect(errors()).toContain("GitHub's answer could not be read");
    }
  });

  test("NO_GITHUB asks nobody and says so", async () => {
    const { run, ran, errors } = setup({}, { NO_GITHUB: "true" });
    expect(await run("security")).toBe(1);
    expect(errors()).toContain("NO_GITHUB is set");
    expect(ran.some(([program]) => program === "gh")).toBe(false);
  });

  test("tells an unprotected branch from a refusal", async () => {
    const { run, output } = setup({
      "branches/main/": refused("gh: Branch not protected (HTTP 404)"),
      "branches/next/": json({ enforce_admins: { enabled: true } }),
    });
    expect(await run("protection")).toBe(0);
    expect(output()).toBe('{"protected":false}');
    expect(await run("protection", "next")).toBe(0);
    expect(output()).toContain("enforce_admins");
    expect(await run("protection", "gone")).toBe(1);
  });

  test("reads CODEOWNERS where GitHub looks for it", async () => {
    const content = btoa("*.ts @acme/web\n");
    const { run, output } = setup({ "contents/CODEOWNERS": json({ content }) });
    expect(await run("codeowners")).toBe(0);
    expect(JSON.parse(output())).toEqual([{ pattern: "*.ts", owners: ["@acme/web"] }]);
    expect(await setup().run("codeowners")).toBe(0);
  });

  test("context marks what GitHub did not tell", async () => {
    const { run, output } = setup({
      contributors: json([{}, {}]),
      dependabot: refused("Dependabot alerts are disabled (HTTP 403)"),
      "code-scanning": json([]),
      protection: refused("Branch not protected (HTTP 404)"),
    });
    expect(await run("context")).toBe(0);
    expect(JSON.parse(output())).toEqual({
      owner: "acme",
      repo: "calc",
      contributor_count: 2,
      security_alert_count: 0,
      dependabot_alert_count: null,
      branch_protection: { protected: false },
      unanswered: {
        dependabot: "GitHub did not answer: Dependabot alerts are disabled (HTTP 403)",
      },
    });
  });

  test("tells who changed a file, how often, and what looks similar", async () => {
    const history = { totalCount: 12 };
    const found = { number: 4, title: "Add sub", state: "open", body: "long" };
    const { run, ran, output } = setup({
      commits: json([commit("ann", "2026-01-02"), commit("ann", "2026-01-01")]),
      graphql: json({ data: { repository: { defaultBranchRef: { target: { history } } } } }),
      "search/issues": json({ items: [found] }),
      "workflows/ci.yml": json({ workflow_runs: [{ id: 1, conclusion: "success" }] }),
    });
    await run("history", "src/a b.ts");
    expect(JSON.parse(output())[0]).toMatchObject({ sha: "abcdef1", message: "Fix" });
    expect(ran.at(-1)?.[2]).toContain("path=src%2Fa%20b.ts");
    await run("blame", "a.ts");
    expect(JSON.parse(output())).toEqual([{ author: "ann", commits: 2, lastDate: "2026-01-02" }]);
    await run("frequency", "a.ts");
    expect(output()).toBe("12");
    expect(ran.at(-1)).toContain("path=a.ts");
    await run("similar", "add sub");
    expect(JSON.parse(output())).toEqual([{ number: 4, title: "Add sub", state: "open" }]);
    await run("actions");
    expect(JSON.parse(output())[0]).toMatchObject({ id: 1, conclusion: "success" });
  });

  test("keeps contributors for an hour, and never keeps a refusal", async () => {
    const answers: Record<string, FakeAnswer> = { contributors: refused("HTTP 502") };
    const { run, output, files } = setup(answers);
    expect(await run("contributors")).toBe(1);
    answers.contributors = json([{ login: "ann" }]);
    expect(await run("contributors")).toBe(0);
    answers.contributors = refused("HTTP 502");
    expect(await run("contributors")).toBe(0);
    expect(output()).toContain("ann");
    await run("cache");
    expect(output()).toContain("1 entries");
    await run("cache", "clear");
    expect([...files.keys()]).toEqual([]);
    expect(await run("contributors")).toBe(1);
  });

  test("says what is missing", async () => {
    const { run, errors } = setup();
    expect(await run("history")).toBe(1);
    expect(errors()).toBe("github history needs <path>");
    expect(await run("dance")).toBe(1);
    expect(await run()).toBe(0);
    const nowhere = fakeWorkspace();
    expect(await runGithubQuery(["context"], nowhere.ws, nowhere.io)).toBe(1);
    expect(nowhere.errors()).toContain("Could not detect GitHub repository");
  });
});

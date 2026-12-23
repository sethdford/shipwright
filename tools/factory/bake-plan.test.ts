import { describe, expect, test } from "bun:test";
import { PLANTED_SECRET } from "./bad-engineers";
import { bakeIssues, bakeModel, type Fate, flakyGithub } from "./bake-plan";
import { featureOf, issueFor } from "./engineer";
import type { ModelCall, ModelTurn } from "./model-server";

const call = (prompt: string, results: readonly string[] = []) =>
  ({ prompt, results }) as unknown as ModelCall;
const text = (turn: ModelTurn): string => JSON.stringify(turn);

describe("the issues of a bake", () => {
  test("are the same for the same seed, and others for another", () => {
    expect(bakeIssues(50, 7)).toEqual(bakeIssues(50, 7));
    expect(bakeIssues(50, 7)).not.toEqual(bakeIssues(50, 8));
  });

  test("hold every kind of trouble, also in a short bake", () => {
    const kinds = (n: number) => new Set<string>(bakeIssues(n, 1).map((i) => i.fate));
    const always: Fate[] = ["broken", "cheat", "good", "leak", "outage", "second-try"];
    expect([...kinds(7)].sort()).toEqual(always);
    expect([...kinds(200)].sort()).toEqual([...always, "shared-file"].sort());
  });

  test("have examples that fit their code", () => {
    for (const { feature } of bakeIssues(30, 3)) {
      const rule = new Function("a", "b", `return ${feature.code}`);
      for (const [args, want] of feature.cases) {
        expect(rule(...args.split(",").map(Number))).toBe(want);
      }
    }
  });
});

describe("the scripted model", () => {
  const issues = bakeIssues(7, 1);
  const pick = (fate: Fate) => {
    const issue = issues.find((i) => i.fate === fate);
    if (!issue) throw new Error(`no ${fate} issue`);
    const { title, body } = issueFor(issue.feature);
    return { issue, build: `LOOP_COMPLETE\n${title}\n${body}` };
  };

  test("works on the issue that asks, not on one that is only mentioned", () => {
    const [first, second] = issues.map((i) => i.feature);
    if (!first || !second) throw new Error("two issues are needed");
    const { title, body } = issueFor(second);
    const prompt = `Lessons: Add ${first.name} went well.\n${title}\n${body}`;
    expect(featureOf(call(prompt), [first, second])).toBe(second);
  });

  test("resolves a conflict for the pull request's own issue, not for the newest commit", () => {
    const [first, second] = issues.map((i) => i.feature);
    if (!first || !second) throw new Error("two issues are needed");
    const log = `## Recent Commits\nabc123 Add ${second.name} (#9)`;
    const prompt = `${log}\npurpose of the pull request:\nAdd ${first.name}`;
    expect(featureOf(call(prompt), [first, second])).toBe(first);
  });

  test("is overloaded for a while during an outage, then works", () => {
    const model = bakeModel(issues);
    const turns = Array.from({ length: 6 }, () => model(call(pick("outage").build)));
    expect(turns.slice(0, 5)).toEqual(Array(5).fill({ status: 529 }));
    expect(turns[5]).toHaveProperty("bash");
  });

  test("builds it wrong once, then right, on a second try", () => {
    const model = bakeModel(issues);
    const { build, issue } = pick("second-try");
    const wrong = "= (): number => 7";
    expect(text(model(call(build)))).toContain(wrong);
    expect(model(call(build, ["", ""]))).toHaveProperty("text");
    const steps = ["", "", "", "", ""].map((_, i, all) => text(model(call(build, all.slice(i)))));
    expect(steps.join("\n")).not.toContain(wrong);
    expect(steps.join("\n")).toContain(issue.feature.code);
  });

  test("stays wrong until the build loop gives up, for every other second try", () => {
    const [issue] = bakeIssues(400, 1).filter(
      (i) => i.fate === "second-try" && /[02468]$/.test(i.feature.name),
    );
    if (!issue) throw new Error("no such issue");
    const { title, body } = issueFor(issue.feature);
    const model = bakeModel([issue]);
    const round = () => {
      const first = text(model(call(`LOOP_COMPLETE\n${title}\n${body}`, [""])));
      model(call(`LOOP_COMPLETE\n${title}\n${body}`, ["", ""]));
      return first.includes("git commit") ? "wrong" : "right";
    };
    expect([round(), round(), round(), round()]).toEqual(["wrong", "wrong", "wrong", "right"]);
  });

  test("commits the planted token only when it leaks", () => {
    const typed = (fate: Fate) => {
      const model = bakeModel(issues);
      const { build } = pick(fate);
      return Array.from({ length: 6 }, (_, i) => text(model(call(build, Array(i).fill("")))));
    };
    expect(typed("leak").join("\n")).toContain(PLANTED_SECRET);
    expect(typed("good").join("\n")).not.toContain(PLANTED_SECRET);
  });
});

test("GitHub refuses about the share it is told to, and never the sign-in check", () => {
  const github = flakyGithub(0.1, 5);
  const refused = (argv: string[]) =>
    Array.from({ length: 2000 }, () => github(argv)).filter(Boolean).length;
  expect(refused(["gh", "pr", "view"])).toBeWithin(150, 250);
  expect(refused(["gh", "auth", "status"])).toBe(0);
});

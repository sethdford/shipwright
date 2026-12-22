import { describe, expect, test } from "bun:test";
import { isSessionWord, leadPrompt, parseTemplate, suggestTemplate } from "./session-plan";

const template = (name: string, ...keywords: string[]) => ({ name, keywords, agents: [] });
const AGENTS = [{ name: "fixer", role: "Fix it", focus: "src/" }, { name: "helper" }];

describe("the plan of a team session", () => {
  test("a template without agents is no template", () => {
    expect(parseTemplate("t", JSON.stringify({ agents: AGENTS, keywords: ["bug"] }))).toEqual({
      name: "t",
      keywords: ["bug"],
      agents: [
        { name: "fixer", role: "Fix it", focus: "src/" },
        { name: "helper", role: "", focus: "" },
      ],
    });
    for (const raw of ["{", "null", "{}", '{"agents":[]}', '{"agents":[null,{"role":"x"}]}']) {
      expect(parseTemplate("t", raw)).toBeNull();
    }
  });

  test("the template with the most keywords in the goal fits best, by whole words", () => {
    const all = [template("feature", "add", "new"), template("bug", "fix", "login bug")];
    expect(suggestTemplate("Fix the LOGIN bug and add a test", all)?.name).toBe("bug");
    expect(suggestTemplate("add a prefix", all)?.name).toBe("feature");
    expect(suggestTemplate("address this", all)).toBeNull();
    expect(suggestTemplate("add, then fix", all)?.name).toBe("feature");
  });

  test("the lead hears the goal, the team, the lessons and the rules", () => {
    const base = { team: "t1", dir: "/repo", memory: "", goal: "", template: null };
    expect(leadPrompt(base)).toBe("");
    const agents = [
      { name: "fixer", role: "Fix it", focus: "src/" },
      { name: "helper", role: "", focus: "" },
    ];
    const full = leadPrompt({
      ...{ ...base, goal: "Add sub", memory: "Run the tests." },
      template: { name: "bug", keywords: [], agents },
    });
    expect(full).toStartWith("GOAL: Add sub\n\nYou are the lead of the agent team");
    expect(full).toContain('- "fixer": Fix it. Focus on files: src/\n- "helper": helps the team');
    expect(full).toContain("Lessons from earlier runs:\nRun the tests.");
    expect(full).not.toContain("Ask the person for the goal");
    expect(leadPrompt({ ...base, goal: "Add sub" })).toContain("Decide how many teammates");
    const noGoal = leadPrompt({ ...base, template: { name: "bug", keywords: [], agents } });
    expect(noGoal).toContain("Ask the person for the goal");
  });

  test("a name has no meaning for files or tmux", () => {
    expect(["a", "team-1", "A_b"].every(isSessionWord)).toBe(true);
    expect(["", "-a", "../a", "a b", "a:1", "a.b", "a".repeat(65)].some(isSessionWord)).toBe(false);
  });
});

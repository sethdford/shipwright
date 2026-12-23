import { describe, expect, test } from "bun:test";
import {
  buildProbeCriticPrompt,
  buildZeroDiffDiagnostic,
  CRITIC_PROBE_TOOLS,
  decideProbeAction,
  parseProbeCriticVerdict,
} from "./probe-critic";

describe("Probe-and-Resume Execution Critic domain (arXiv:2610.21088)", () => {
  test("prompt instructs S0 diff comparison, live probes, and structured verdict output", () => {
    const prompt = buildProbeCriticPrompt({
      baseRef: "abc1234",
      testCmd: "bun test",
      round: 1,
      maxRounds: 2,
      diffStat: "src/foo.ts | 10 +++",
      minutes: 10,
    });
    expect(prompt).toContain("You are stopped after 10 minutes");
    expect(prompt).toContain("has just passed on exactly this code");
    expect(prompt).not.toContain("An earlier critic ended without a verdict");
    expect(prompt).toContain("git diff abc1234");
    expect(prompt).toContain("git show abc1234:<path>");
    expect(prompt).toContain("DISPOSABLE FORK");
    expect(prompt).toContain("PROBE_VERDICT_JSON:");
    expect(CRITIC_PROBE_TOOLS).toContain("Edit");
    expect(CRITIC_PROBE_TOOLS).toContain("Bash");
  });

  test("a missing marker names the critic's last words, so the failure can be diagnosed (#4566)", () => {
    const v = parseProbeCriticVerdict("Ran the suite.\n  Reached max turns (10)");
    expect(v.approved).toBe(false);
    expect(v.summary).toContain("the critic ended with: Ran the suite. Reached max turns (10)");
    expect(parseProbeCriticVerdict("").summary).toContain("(no output)");
  });

  test("parseProbeCriticVerdict approves clean verdict and rejects when blocking defects exist", () => {
    const okOut =
      'Ran edge probes.\nPROBE_VERDICT_JSON: {"approved":true,"summary":"All probes passed","checksRun":["bun test"],"challengerFindings":[],"defects":[]}';
    const v1 = parseProbeCriticVerdict(okOut);
    expect(v1.approved).toBe(true);
    expect(v1.checksRun).toEqual(["bun test"]);

    const contradict =
      'PROBE_VERDICT_JSON: {"approved":true,"summary":"Mostly ok","checksRun":[],"challengerFindings":[],"defects":[{"severity":"blocker","location":"src/a.ts:12","evidence":"crashes on empty input","reproCommand":"bun test src/a.test.ts"}]}';
    const v2 = parseProbeCriticVerdict(contradict);
    expect(v2.approved).toBe(false);
    expect(v2.defects[0]?.reproCommand).toBe("bun test src/a.test.ts");
  });

  test("parseProbeCriticVerdict fails closed on missing or corrupt JSON", () => {
    expect(parseProbeCriticVerdict("Looks great to me!").approved).toBe(false);
    expect(parseProbeCriticVerdict("PROBE_VERDICT_JSON: {bad json").approved).toBe(false);
  });

  test("no verdict is neither an approval nor something for the builder to fix (ADR-0059)", () => {
    for (const said of ["", "Reached max turns (30)", "PROBE_VERDICT_JSON: {bad json"]) {
      const v = parseProbeCriticVerdict(said);
      expect(v.approved).toBe(false);
      expect(decideProbeAction(v, 1, 2)).toEqual({ action: "no_verdict", feedback: "" });
    }
  });

  test("decideProbeAction resumes builder while rounds remain and exhausts at maxRounds", () => {
    const rejected = parseProbeCriticVerdict(
      'PROBE_VERDICT_JSON: {"approved":false,"summary":"Edge case failed","checksRun":["bun test"],"challengerFindings":["empty list unchecked"],"defects":[{"severity":"major","location":"a.ts:4","evidence":"throws TypeError"}]}',
    );
    const r1 = decideProbeAction(rejected, 1, 2);
    expect(r1.action).toBe("resume_builder");
    expect(r1.feedback).toContain("[MAJOR] a.ts:4: throws TypeError");
    expect(r1.feedback).toContain("empty list unchecked");

    const r2 = decideProbeAction(rejected, 2, 2);
    expect(r2.action).toBe("exhausted");
  });

  test("buildZeroDiffDiagnostic produces actionable recovery prompt", () => {
    const diag = buildZeroDiffDiagnostic(1, 0, "I investigated the files.");
    expect(diag).toContain("+0 diff insertions");
    expect(diag).toContain("I investigated the files.");
  });
});

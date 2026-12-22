import { describe, expect, test } from "bun:test";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import { runPcc } from "./pcc";

const TELEMETRY = "/home/.shipwright/pcc-latest.json";

function world() {
  const w = fakeWorkspace();
  return { ...w, run: (...args: string[]) => runPcc(args, w.ws, w.io) };
}

describe("pcc", () => {
  test("a new bundle proves nothing, so it is refused", async () => {
    const w = world();
    expect(await w.run("init", "--out", "b.json", "--commit", "abc")).toBe(0);
    expect(w.output()).toContain("Wrote PCC bundle to b.json");
    expect(JSON.parse(w.files.get("b.json") ?? "").commitSha).toBe("abc");
    expect(await w.run("verify", "--bundle", "b.json", "--sarif", "out.sarif")).toBe(2);
    expect(w.output()).toContain("pcc: REJECT");
    const sarif = JSON.parse(w.files.get("out.sarif") ?? "");
    expect(sarif.runs[0].results.length).toBeGreaterThan(3);
  });

  test("the demo bundle passes, unless a stricter limit is asked", async () => {
    const w = world();
    await w.run("init", "--demo", "--out", "demo.json");
    w.output();
    expect(await w.run("verify", "--bundle", "demo.json", "--json")).toBe(0);
    const report = JSON.parse(w.output());
    expect(report.verdict).toBe("ALLOW_ZERO_HUMAN_MERGE");
    expect(await w.run("verify", "--bundle", "demo.json", "--min-mutation", "95")).toBe(2);
    const told = JSON.parse(w.files.get(TELEMETRY) ?? "");
    expect(told).toMatchObject({ recordedVerdicts: 2, allowedVerdicts: 1, autoMergeRatePct: 50 });
  });

  test("the machine check fails closed when its tools are missing", async () => {
    const w = world();
    await w.run("init", "--demo", "--out", "demo.json");
    w.output();
    const code = await w.run("verify", "--bundle", "demo.json", "--machine-tcb", "--json");
    expect(code).toBe(2);
    const gate = JSON.parse(w.output()).gates.at(-1);
    expect(gate).toMatchObject({ id: "G9_MACHINE_TCB", passed: false });
  });

  test("something that is no bundle is refused with a reason", async () => {
    const w = world();
    for (const [name, text] of [
      ["text.json", "hello"],
      ["empty.json", "{}"],
      ["null.json", "null"],
    ] as const) {
      w.files.set(name, text);
      expect(await w.run("verify", "--bundle", name)).toBe(1);
      expect(w.errors()).toContain(`Not a PCC bundle, so nothing was verified: ${name}`);
    }
    expect(await w.run("verify", "--bundle", "gone.json")).toBe(1);
    expect(await w.run("verify")).toBe(1);
    expect(w.files.has(TELEMETRY)).toBe(false);
  });

  test("a broken record of earlier verdicts does not stop a new one", async () => {
    const w = world();
    w.files.set(TELEMETRY, "{");
    await w.run("init", "--demo", "--out", "demo.json");
    expect(await w.run("verify", "--bundle", "demo.json")).toBe(0);
  });

  test("help, and a bundle on the screen", async () => {
    const w = world();
    expect(await w.run()).toBe(0);
    expect(w.output()).toContain("pcc verify");
    await w.run("init");
    expect(JSON.parse(w.output()).schema).toBe(1);
  });
});

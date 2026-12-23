import { describe, expect, test } from "bun:test";
import { helloCommand } from "../src/cli/commands/hello";
import { main } from "../src/main";
import { commandContext } from "../src/testing/cli-harness";
import { hello } from "../src/contexts/platform";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) } };
}

describe("hello shows the version", () => {
  test("AC-1: bare hello prints one line with greeting and version, exit 0", async () => {
    const c = capture();
    const code = await helloCommand.run([], commandContext(c.io));
    expect(code).toBe(0);
    expect(c.out.length).toBe(1);
    expect(c.out[0].startsWith("hello world")).toBe(true);
    expect(c.out[0]).toContain("5.0.0");
  });

  test("AC-2: the version comes from the command context", async () => {
    const outputs: string[] = [];
    for (const version of ["5.0.0", "7.8.9"]) {
      const c = capture();
      const ctx = { ...commandContext(c.io), version };
      expect(await helloCommand.run([], ctx)).toBe(0);
      expect(c.out.length).toBe(1);
      expect(c.out[0]).toContain(version);
      outputs.push(c.out[0]);
    }
    expect(outputs[0]).not.toBe(outputs[1]);
  });

  test("AC-3: dispatcher output carries the package.json version", async () => {
    const pkg = (await import("../package.json")).default as { version: string };
    const c = capture();
    expect(await main(["hello"], c.io)).toBe(0);
    expect(c.out.length).toBe(1);
    expect(c.out[0].startsWith("hello world")).toBe(true);
    expect(c.out[0]).toContain(pkg.version);
  });

  test.each([["--version"], ["-v"]])("AC-4: %s still prints only the bare version", async (flag) => {
    const c = capture();
    expect(await helloCommand.run([flag], commandContext(c.io))).toBe(0);
    expect(c.out).toEqual(["5.0.0"]);
  });

  test("AC-4: unknown option still exits 1", async () => {
    const c = capture();
    expect(await helloCommand.run(["--invalid"], commandContext(c.io))).toBe(1);
    expect(c.err).toEqual(["✗ Unknown option: --invalid"]);
  });

  test("AC-5: application hello(version) formats greeting with version", () => {
    const fn = hello as unknown as (v: string) => string;
    expect(fn("1.2.3")).toBe("hello world (shipwright 1.2.3)");
    expect(fn("9.0.1")).toBe("hello world (shipwright 9.0.1)");
  });
});

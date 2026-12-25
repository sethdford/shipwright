import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv } from "../../testing/test-env";
import { childEnv, findInPath } from "./child-env";

test("a child gets the variables that have a value, also an empty one", () => {
  expect(childEnv({ A: "1", B: undefined, C: "" })).toEqual({ A: "1", C: "" });
});

test("finds the first program on the PATH that can run", () => {
  const env = createTestEnv();
  try {
    const [one, two] = [join(env.home, "one"), join(env.home, "two")];
    for (const dir of [one, two]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "tool"), "");
    }
    chmodSync(join(one, "tool"), 0o644);
    chmodSync(join(two, "tool"), 0o755);
    expect(findInPath("tool", `:${one}:${two}`)).toBe(join(two, "tool"));
    expect(findInPath("other", `${one}:${two}`)).toBeNull();
    expect(findInPath("tool", undefined)).toBeNull();
  } finally {
    env.cleanup();
  }
});

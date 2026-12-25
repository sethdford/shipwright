import { describe, expect, test } from "bun:test";
import { FOR_PEOPLE, scan, undocumentedForPeople, unreachableScripts } from "./bash-reachability";

const files = (entries: Record<string, string>) => new Map(Object.entries(entries));

describe("bash scripts that nothing runs (ADR-0068)", () => {
  test("a script named by a workflow, by src/ or by a reachable script is reachable", () => {
    const texts = files({
      ".github/workflows/a.yml": "run: bash scripts/ci/one.sh",
      "scripts/ci/one.sh": 'source "$DIR/../lib/two.sh"',
      "scripts/lib/two.sh": "true",
      "src/adapters/x.ts": 'const S = "scripts/lib/three.sh";',
      "scripts/lib/three.sh": "true",
    });
    expect(unreachableScripts(texts)).toEqual([]);
  });

  test("scripts that only name each other are not reachable", () => {
    const texts = files({
      "scripts/lib/a.sh": "source lib/b.sh",
      "scripts/lib/b.sh": "source lib/a.sh",
    });
    expect(unreachableScripts(texts)).toEqual(["scripts/lib/a.sh", "scripts/lib/b.sh"]);
  });

  test("a test, a page, a comment or a list of paths does not make a script reachable", () => {
    const texts = files({
      "scripts/lib/old.sh": "true",
      "scripts/sw-lib-old-test.sh": "source lib/old.sh",
      "docs/architecture.md": "`scripts/lib/old.sh`",
      "src/adapters/y.ts": "// ported from scripts/lib/old.sh",
      "config/policy.json": '["scripts/lib/old.sh"]',
    });
    expect(unreachableScripts(texts)).toEqual(["scripts/lib/old.sh"]);
  });

  test("a script kept for people must stay on its page", () => {
    const [script = "", page = ""] = Object.entries(FOR_PEOPLE)[0] ?? [];
    expect(undocumentedForPeople(files({ [page]: "nothing" }))).toContain(script);
    expect(unreachableScripts(files({ [script]: "true" }))).toEqual([]);
  });

  test("this repository has none", async () => {
    expect(await scan()).toEqual([]);
  });
});

import { describe, expect, test } from "bun:test";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import { runDocs } from "./docs";

const section = (id: string, body: string) => `<!-- AUTO:${id} -->\n${body}\n<!-- /AUTO:${id} -->`;

function repo(readme: string, more: Record<string, string> = {}) {
  return fakeWorkspace({
    files: {
      "/repo/README.md": readme,
      "/repo/scripts/sw": "#!/usr/bin/env bash\n",
      "/repo/scripts/sw-cost.sh": "#!/usr/bin/env bash\n# sw-cost.sh — Counts $& and $1\n",
      "/repo/scripts/sw-plain.sh": "echo\n",
      "/repo/scripts/sw-cost-test.sh": "echo\n",
      ...more,
    },
  });
}

describe("docs", () => {
  test("check finds a stale section, sync repairs it, and then check is content", async () => {
    const w = repo(`# Hi\n${section("core-scripts", "old")}\nMy own words.\n`);
    expect(await runDocs(["check"], w.ws, w.io)).toBe(1);
    expect(w.errors()).toContain("1 stale");
    expect(w.files.get("/repo/README.md")).toContain("old");

    expect(await runDocs(["sync"], w.ws, w.io)).toBe(0);
    expect(w.output()).toContain("Updated 1 stale section(s).");
    const text = w.files.get("/repo/README.md") ?? "";
    expect(text).toContain("My own words.");
    expect(text).toContain("| `scripts/sw-cost.sh` | 3 | Counts $& and $1 |");
    expect(text).toContain("| `scripts/sw` | 2 | CLI router |");
    expect(text).toContain("| `scripts/sw-plain.sh` | 2 | Shipwright CLI module |");
    expect(text).not.toContain("sw-cost-test.sh");

    expect(await runDocs(["check"], w.ws, w.io)).toBe(0);
    expect(await runDocs(["sync"], w.ws, w.io)).toBe(0);
    expect(w.output()).toContain("already fresh");
  });

  test("markers with other spacing are repaired too", async () => {
    const w = repo("<!--AUTO:test-suites-->\nold\n<!--/AUTO:test-suites-->\n");
    await runDocs(["sync"], w.ws, w.io);
    expect(w.files.get("/repo/README.md")).toContain("`scripts/sw-cost-test.sh`");
    expect(await runDocs(["check"], w.ws, w.io)).toBe(0);
  });

  test("a section that nothing generates keeps its text", async () => {
    const mine = section("handmade", "precious words");
    const w = repo(mine);
    expect(await runDocs(["sync"], w.ws, w.io)).toBe(0);
    expect(w.files.get("/repo/README.md")).toBe(mine);
    expect(w.errors()).toContain("README.md: handmade");
  });

  test("the feature flags come from the configuration", async () => {
    const readme = section("feature-flags", "old");
    const w = repo(readme, {
      "/repo/.claude/daemon-config.json":
        '{"intelligence":{"architecture_enabled":false,"deep":{"x":1}}}',
    });
    await runDocs(["sync"], w.ws, w.io);
    const text = w.files.get("/repo/README.md") ?? "";
    expect(text).toContain("| `intelligence.architecture_enabled` | `false` |");
    expect(text).not.toContain("deep");

    const broken = repo(readme, { "/repo/.claude/daemon-config.json": "{" });
    await runDocs(["sync"], broken.ws, broken.io);
    expect(broken.files.get("/repo/README.md")).toContain("intelligence.architecture_enabled");
  });

  test("report, help and an unknown word", async () => {
    const w = repo(section("core-scripts", "old"));
    expect(await runDocs(["report"], w.ws, w.io)).toBe(0);
    expect(w.output()).toContain("1 AUTO section(s), 1 stale");
    expect(await runDocs([], w.ws, w.io)).toBe(0);
    expect(w.output()).toContain("USAGE");
    expect(await runDocs(["sink"], w.ws, w.io)).toBe(1);
    expect(w.errors()).toContain("Unknown command: sink");
  });
});

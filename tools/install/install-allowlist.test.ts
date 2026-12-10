import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { USER_AGENTS, USER_HOOKS } from "../../scripts/install-allowlist.mjs";

const ROOT = resolve(import.meta.dir, "../..");
const DEV_ONLY = ["reviewer.md", "verifier.md", "porter.md", "check-fast-on-stop.sh"];

test("dev-only agents and hooks are never installed into ~/.claude", () => {
  for (const name of DEV_ONLY) {
    expect(USER_AGENTS).not.toContain(name);
    expect(USER_HOOKS).not.toContain(name);
  }
});

test("every allowlisted file exists in the package", () => {
  for (const name of USER_AGENTS) expect(existsSync(join(ROOT, ".claude/agents", name))).toBe(true);
  for (const name of USER_HOOKS) expect(existsSync(join(ROOT, ".claude/hooks", name))).toBe(true);
});

test("pre-tool-use.sh emits valid JSON for shell script edits", () => {
  const payload = JSON.stringify({
    tool_name: "Edit",
    tool_input: { file_path: "scripts/example.sh", new_string: "echo ok" },
  });
  const res = Bun.spawnSync(["bash", join(ROOT, ".claude/hooks/pre-tool-use.sh")], {
    stdin: new TextEncoder().encode(payload),
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(res.exitCode).toBe(0);
  const parsed = JSON.parse(res.stdout.toString());
  expect(parsed.hookSpecificOutput?.hookEventName).toBe("PreToolUse");
  expect(parsed.hookSpecificOutput?.additionalContext).toContain("SHIPWRIGHT SHELL RULES");
});

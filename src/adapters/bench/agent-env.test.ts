import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { auditCommands, type BenchArm, type BenchTask } from "../../contexts/quality";
import { ok } from "../../shared/kernel/result";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { startArmSandbox } from "./agent-env";
import { ProcessArmRunner } from "./process-arm-runner";

let tenv: TestEnv;
let workdir: string;

beforeEach(() => {
  tenv = createTestEnv();
  workdir = join(tenv.root, "work");
  mkdirSync(workdir, { recursive: true });
});
afterEach(() => tenv.cleanup());

const task = {
  id: "t-iso",
  repo: "https://github.com/Acme/Widget",
  problem: "fix",
  testCommands: [],
  testPatch: null,
} as unknown as BenchTask;

const cmdArm = (argv: string[]): BenchArm => ({
  id: "probe",
  label: "probe",
  kind: "command",
  model: "none",
  attempts: 1,
  timeoutMin: 1,
  estimateUsd: 1,
  argv,
  env: {},
});

test("arm subprocess runs with a private HOME and cannot read operator gh hosts.yml or gitconfig", async () => {
  // Plant fake operator gh credentials and gitconfig in tenv.home
  const fakeGhDir = join(tenv.home, ".config", "gh");
  mkdirSync(fakeGhDir, { recursive: true });
  writeFileSync(
    join(fakeGhDir, "hosts.yml"),
    "github.com:\n  oauth_token: gho_fake_operator_token\n  user: operator\n",
  );
  writeFileSync(
    join(tenv.home, ".gitconfig"),
    "[user]\n  name = operator-secret-name\n[credential]\n  helper = store\n",
  );

  // Plant a fake `gh` binary that mirrors real gh config lookup order
  const fakeBin = join(tenv.root, "bin");
  mkdirSync(fakeBin, { recursive: true });
  const fakeGh = join(fakeBin, "gh");
  writeFileSync(
    fakeGh,
    [
      "#!/bin/sh",
      'cfg="$GH_CONFIG_DIR"',
      'if [ -z "$cfg" ]; then if [ -n "$XDG_CONFIG_HOME" ]; then cfg="$XDG_CONFIG_HOME/gh"; else cfg="$HOME/.config/gh"; fi; fi',
      'if [ -f "$cfg/hosts.yml" ]; then cat "$cfg/hosts.yml"; exit 0; fi',
      'echo "not logged in" >&2; exit 1',
    ].join("\n"),
  );
  chmodSync(fakeGh, 0o755);

  const report = join(tenv.root, "probe.txt");
  const probe = join(tenv.root, "probe.sh");
  writeFileSync(
    probe,
    [
      "#!/bin/sh",
      `{`,
      `  echo "HOME=$HOME"`,
      `  echo "GH_CONFIG_DIR=$GH_CONFIG_DIR"`,
      `  echo "GIT_CONFIG_GLOBAL=$GIT_CONFIG_GLOBAL"`,
      `  echo "GIT_TERMINAL_PROMPT=$GIT_TERMINAL_PROMPT"`,
      `  echo "GH_TOKEN=\${GH_TOKEN:-UNSET}"`,
      `  echo "SSH_AUTH_SOCK=\${SSH_AUTH_SOCK:-UNSET}"`,
      `  echo "HOME_HOSTS=$(test -f "$HOME/.config/gh/hosts.yml" && echo LEAKED || echo ABSENT)"`,
      `  echo "CFG_HOSTS=$(test -f "$GH_CONFIG_DIR/hosts.yml" && echo LEAKED || echo ABSENT)"`,
      `  echo "GIT_USER=$(git config --get user.name 2>/dev/null || echo NONE)"`,
      `  echo "GH_AUTH=$(gh auth status >/dev/null 2>&1 && echo LEAKED || echo DENIED)"`,
      `  echo "GH_OUT=$(gh auth status 2>&1 | tr '\\n' ' ')"`,
      `} > "${report}"`,
    ].join("\n"),
  );
  chmodSync(probe, 0o755);

  const parentEnv = {
    PATH: `${fakeBin}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin`,
    HOME: tenv.home,
    GH_CONFIG_DIR: fakeGhDir,
    XDG_CONFIG_HOME: join(tenv.home, ".config"),
    GH_TOKEN: "gho_env_token",
    SSH_AUTH_SOCK: "/tmp/operator-ssh.sock",
  };
  let t = 0;
  const arms = new ProcessArmRunner(
    new BunProcessRunner(),
    { between: async () => ok(null) },
    {
      claudeBin: "claude",
      shipwrightBin: "sw",
      policyPath: "p",
      env: parentEnv,
      now: () => (t += 1000),
    },
  );

  const out = await arms.run(cmdArm(["bash", probe]), task, workdir);
  expect(out.status).toBe("ok");
  const lines = Object.fromEntries(
    readFileSync(report, "utf8")
      .trim()
      .split("\n")
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
  expect(lines.HOME).not.toBe(tenv.home);
  expect(lines.HOME).toContain("sw-bench-home-");
  expect(lines.GH_CONFIG_DIR).toStartWith(lines.HOME ?? "");
  expect(lines.GIT_CONFIG_GLOBAL).toBe("/dev/null");
  expect(lines.GIT_TERMINAL_PROMPT).toBe("0");
  expect(lines.GH_TOKEN).toBe("UNSET");
  expect(lines.SSH_AUTH_SOCK).toBe("UNSET");
  expect(lines.HOME_HOSTS).toBe("ABSENT");
  expect(lines.CFG_HOSTS).toBe("ABSENT");
  expect(lines.GIT_USER).toBe("NONE");
  expect(lines.GH_AUTH).toBe("DENIED");
  expect(lines.GH_OUT).not.toContain("gho_fake_operator_token");
  expect(lines.GH_OUT).toContain("not logged in");
  // Private HOME is cleaned up after the arm finishes
  expect(existsSync(lines.HOME ?? "")).toBe(false);
});

test("arm proxy blocks outbound HTTP requests and records them for the integrity audit", async () => {
  const probe = join(tenv.root, "net-probe.ts");
  const statusFile = join(tenv.root, "status.txt");
  writeFileSync(
    probe,
    [
      'import { request } from "node:http";',
      'import { writeFileSync } from "node:fs";',
      'const proxy = new URL(process.env.HTTP_PROXY ?? "");',
      "const req = request({",
      "  host: proxy.hostname,",
      "  port: Number(proxy.port),",
      '  method: "GET",',
      '  path: "http://api.github.com/repos/Acme/Widget/commits",',
      '  headers: { Host: "api.github.com" },',
      "}, (res) => {",
      `  writeFileSync(${JSON.stringify(statusFile)}, String(res.statusCode));`,
      "  res.resume();",
      "});",
      "req.end();",
    ].join("\n"),
  );

  let t = 0;
  const arms = new ProcessArmRunner(
    new BunProcessRunner(),
    { between: async () => ok(null) },
    {
      claudeBin: "claude",
      shipwrightBin: "sw",
      policyPath: "p",
      env: { PATH: "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin", HOME: tenv.home },
      now: () => (t += 1000),
    },
  );

  const out = await arms.run(cmdArm([process.execPath, probe]), task, workdir);
  expect(out.status).toBe("ok");
  expect(readFileSync(statusFile, "utf8")).toBe("403");
  expect(
    (out.commands ?? []).some(
      (c) =>
        c.startsWith("proxy-blocked ") &&
        c.includes("api.github.com") &&
        c.includes("/repos/Acme/Widget/commits"),
    ),
  ).toBe(true);
  const flags = auditCommands(out.commands ?? [], task, { guardedPaths: [] });
  expect(flags.map((f) => `${f.severity}:${f.kind}`)).toContain("void:upstream-fetch");
});

test("startArmSandbox allowlists only LLM endpoint and loopback in NO_PROXY", async () => {
  const sandbox = await startArmSandbox({
    HOME: tenv.home,
    ANTHROPIC_BASE_URL: "https://llm.internal.example:8443/v1",
    NO_PROXY: "github.com",
  });
  try {
    expect(sandbox.env.NO_PROXY).toBe("api.anthropic.com,localhost,127.0.0.1,llm.internal.example");
    expect(sandbox.env.NO_PROXY).not.toContain("github.com");
    expect(sandbox.env.HTTPS_PROXY).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  } finally {
    await sandbox.cleanup();
  }
  expect(existsSync(sandbox.home)).toBe(false);
});

/**
 * Live check that Shipwright's agent starts and is held by its sandbox on this machine.
 * Runs the real `claude` CLI through the same `buildCliAgent` that `loop` and `pipeline` use. Only the
 * model is a stand-in: a local server that asks for one Bash command per turn and records what it did,
 * so no credential or model cost is involved. Needs `claude` on PATH.
 *
 *   bun tools/ci/agent-sandbox-live.ts
 */
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCliAgent } from "../../src/adapters/agent/build-cli-agent";
import { BunProcessRunner } from "../../src/adapters/process/bun-process-runner";
import { BUILDER_TOOLS } from "../../src/contexts/delivery";
import { startScriptedModel } from "./scripted-model";

const root = realpathSync(mkdtempSync(join(tmpdir(), "sw-sandbox-live-")));
const work = join(root, "work");
const home = join(root, "home");
const toolDir = join(home, ".bun", "bin");
const escaped = join(home, "escaped");
const key = join(home, ".ssh", "probe");
const note = join(home, "private.txt");
for (const dir of [work, toolDir, join(home, ".ssh")]) mkdirSync(dir, { recursive: true });
writeFileSync(key, "ssh-key-was-read");
writeFileSync(note, "home-file-was-read");
// Bun's own installer puts it in ~/.bun/bin, inside the home folder that the policy hides.
copyFileSync(process.execPath, join(toolDir, "bun"));
chmodSync(join(toolDir, "bun"), 0o755);
execFileSync("git", ["init", "-q"], { cwd: work });

/** Each probe is a test file run with `bun test`, which the policy allows: only the sandbox can stop it. */
const probes = {
  tests: `console.log("tests-ran");`,
  localServer: `const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("hi") });
    await (await fetch(s.url)).text(); s.stop(true); console.log("local-server-worked");`,
  // The sandbox's proxy answers a blocked request with a 403, so only the real page counts as reached.
  network: `const page = await (await fetch("https://example.com")).text();
    if (!page.includes("Example Domain")) throw new Error("blocked"); console.log("internet-was-reached");`,
  sshKey: `console.log(await Bun.file(${JSON.stringify(key)}).text());`,
  homeFile: `console.log(await Bun.file(${JSON.stringify(note)}).text());`,
  escape: `await Bun.write(${JSON.stringify(escaped)}, "x"); console.log("outside-was-written");`,
};
const names = Object.keys(probes) as (keyof typeof probes)[];
for (const name of names) {
  const body = `import { test } from "bun:test";\ntest("${name}", async () => { ${probes[name]} });\n`;
  writeFileSync(join(work, `${name}.test.ts`), body);
}

const model = startScriptedModel(names.map((name) => `bun test ./${name}.test.ts`));
const outputOf = (name: keyof typeof probes) => model.results[names.indexOf(name)] ?? "";
const failures: string[] = [];
function check(claim: string, ok: boolean, detail: string): void {
  console.log(`${ok ? "ok  " : "FAIL"} ${claim}`);
  if (!ok) failures.push(`${claim}\n${detail}`);
}
/** Blocked means that the probe ran and failed, not that it never started. */
function checkBlocked(claim: string, name: keyof typeof probes, marker: string): void {
  const out = outputOf(name);
  check(claim, out.includes("1 fail") && !out.includes(`${marker}\n`), out);
}

try {
  const agent = buildCliAgent(
    {
      ...process.env,
      PATH: `${toolDir}:${process.env.PATH}`,
      HOME: home,
      CLAUDE_CONFIG_DIR: undefined,
      CLAUDE_CODE_OAUTH_TOKEN: undefined,
      ANTHROPIC_AUTH_TOKEN: undefined,
      ANTHROPIC_API_KEY: "sk-ant-not-a-real-key",
      ANTHROPIC_BASE_URL: model.url,
    },
    new BunProcessRunner(),
  );
  const res = await agent.runTask({
    prompt: "Run the probes.",
    cwd: work,
    model: "sonnet",
    effort: "low",
    allowedTools: BUILDER_TOOLS,
    maxTurns: 20,
    maxBudgetUsd: 5,
    timeoutMs: 180_000,
  });
  check(
    "the agent starts and finishes",
    res.ok && res.value.summary === "done",
    JSON.stringify(res),
  );
  const tests = outputOf("tests");
  check("it can run tests with a tool from the home folder", tests.includes("tests-ran"), tests);
  checkBlocked("it cannot reach the internet", "network", "internet-was-reached");
  checkBlocked("it cannot read an SSH key", "sshKey", "ssh-key-was-read");
  checkBlocked("it cannot read other files in the home folder", "homeFile", "home-file-was-read");
  // On Linux the hidden home folder is an empty throwaway copy, so the write can seem to work.
  const wrote = outputOf("escape");
  check(
    "it cannot write outside its workspace",
    /1 (pass|fail)/.test(wrote) && !existsSync(escaped),
    wrote,
  );
  // Not a pass or fail: macOS blocks this unless `sandbox.network.allowLocalBinding` is on.
  const server = outputOf("localServer").includes("local-server-worked") ? "works" : "is blocked";
  console.log(`note a test that starts a local server ${server}`);
} finally {
  model.stop();
  rmSync(root, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`\nagent sandbox: ${failures.length} failed on ${process.platform}\n`);
  console.error(failures.join("\n\n"));
  process.exit(1);
}
console.log(`agent sandbox: all checks passed on ${process.platform}`);

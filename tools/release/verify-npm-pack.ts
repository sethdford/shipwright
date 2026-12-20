#!/usr/bin/env bun
/**
 * Clean-room E2E verifier for the published `shipwright-cli` npm tarball.
 * Packs via `npm pack`, audits tarball hygiene, installs globally into an isolated
 * prefix + HOME, and proves CLI commands, Z3 proofs, RefineAct/BFT guards, MCP/A2A,
 * and `shipwright dashboard start|status|stop` all pass with zero errors.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "../..");

interface CmdResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

function runCmd(
  bin: string,
  args: readonly string[],
  opts: { readonly cwd: string; readonly env: Record<string, string> },
): CmdResult {
  try {
    const stdout = execFileSync(bin, [...args], {
      cwd: opts.cwd,
      env: opts.env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 120_000,
    });
    return { exitCode: 0, stdout, stderr: "" };
  } catch (err: unknown) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { exitCode: e.status ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
  }
}

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`pack:verify FAILED — ${msg}`);
}

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", rej);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 18799;
      srv.close(() => res(port));
    });
  });
}

function auditTarballEntries(tgzPath: string): void {
  const listing = execFileSync("tar", ["-tzf", tgzPath], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  const forbidden = listing.filter(
    (p) =>
      p.endsWith(".test.ts") ||
      p.includes("dashboard/node_modules/") ||
      p.includes("dashboard/coverage/") ||
      p.endsWith("vitest.config.ts") ||
      p.endsWith("dashboard/public/dist/main.js.map") ||
      p.includes("docs/superpowers/") ||
      p.includes("docs/plans/"),
  );
  assert(forbidden.length === 0, `Forbidden files in tarball: ${forbidden.slice(0, 5).join(", ")}`);
  const required = [
    "package/scripts/sw",
    "package/src/cli.ts",
    "package/dashboard/server.ts",
    "package/dashboard/public/index.html",
    "package/dashboard/public/dist/main.js",
    "package/README.md",
    "package/SECURITY.md",
  ];
  for (const req of required) {
    assert(listing.includes(req), `Missing required runtime file in tarball: ${req}`);
  }
  console.log(
    `✓ Tarball hygiene clean (${listing.length} files, 0 test/cache leaks, dist/main.js present)`,
  );
}

async function verifyDashboardLifecycle(
  bin: string,
  cwd: string,
  env: Record<string, string>,
  version: string,
): Promise<void> {
  const port = await freePort();
  const started = runCmd(bin, ["dashboard", "start", "--port", String(port)], { cwd, env });
  assert(started.exitCode === 0, `dashboard start failed: ${started.stderr}`);
  try {
    const base = `http://127.0.0.1:${port}`;
    let healthy = false;
    for (let i = 0; i < 60; i++) {
      try {
        const res = await fetch(`${base}/api/health`);
        if (res.ok) {
          healthy = true;
          break;
        }
      } catch {
        // retry until listening
      }
      await Bun.sleep(100);
    }
    assert(healthy, "Packaged dashboard did not become healthy on /api/health");
    const bundleRes = await fetch(`${base}/dist/main.js`);
    assert(bundleRes.status === 200, `/dist/main.js returned ${bundleRes.status}`);
    const v6Res = await fetch(`${base}/api/frontier/v6`);
    assert(v6Res.status === 200, `/api/frontier/v6 returned ${v6Res.status}`);
    const v7Res = await fetch(`${base}/api/frontier/v7`);
    assert(v7Res.status === 200, `/api/frontier/v7 returned ${v7Res.status}`);
    const v7Json = (await v7Res.json()) as {
      version?: string;
      z3Theorems?: number;
      pccGates?: number;
    };
    assert(
      v7Json.version === version && v7Json.z3Theorems === 6 && v7Json.pccGates === 8,
      `Expected /api/frontier/v7 ${version} (6 Z3, 8 PCC), got ${JSON.stringify(v7Json)}`,
    );
    const v8Res = await fetch(`${base}/api/frontier/v8`);
    assert(v8Res.status === 200, `/api/frontier/v8 returned ${v8Res.status}`);
    const v9Res = await fetch(`${base}/api/frontier/v9`);
    assert(v9Res.status === 200, `/api/frontier/v9 returned ${v9Res.status}`);
    const v9Json = (await v9Res.json()) as {
      version?: string;
      adr?: string;
      enginesActive?: number;
    };
    assert(
      v9Json.version === version && v9Json.adr === "ADR-0034" && v9Json.enginesActive === 6,
      `Expected /api/frontier/v9 ${version} (ADR-0034, 6 engines), got ${JSON.stringify(v9Json)}`,
    );
    const cardRes = await fetch(`${base}/.well-known/agent.json`);
    assert(cardRes.status === 200, `/.well-known/agent.json returned ${cardRes.status}`);
    const st = runCmd(bin, ["dashboard", "status"], { cwd, env });
    assert(st.exitCode === 0 && st.stdout.includes("running"), `Unexpected status: ${st.stdout}`);
    console.log(
      `✓ Packaged dashboard E2E green (port ${port}: /api/health, /dist/main.js, /api/frontier/v6–v9, agent.json)`,
    );
  } finally {
    const stopped = runCmd(bin, ["dashboard", "stop"], { cwd, env });
    assert(stopped.exitCode === 0, `dashboard stop failed: ${stopped.stderr}`);
  }
}

function verifyInstalledCli(
  bin: string,
  cwd: string,
  env: Record<string, string>,
  version: string,
): void {
  const ver = runCmd(bin, ["--version"], { cwd, env });
  assert(ver.exitCode === 0 && ver.stdout.includes(`v${version}`), `Bad --version: ${ver.stdout}`);

  const prove = runCmd(bin, ["prove", "--all", "--json"], { cwd, env });
  assert(prove.exitCode === 0, `prove --all failed: ${prove.stderr}`);
  const proveJson = JSON.parse(prove.stdout) as { verdict?: string; proved?: number };
  assert(
    proveJson.verdict === "proved" && (proveJson.proved ?? 0) >= 6,
    `Unexpected prove: ${prove.stdout}`,
  );

  const allow = runCmd(
    bin,
    ["guard", "check", "--kind", "write", "--target", "src/app.ts", "--json"],
    { cwd, env },
  );
  assert(allow.exitCode === 0, `guard allow failed: ${allow.stderr}`);

  const deny = runCmd(
    bin,
    ["guard", "check", "--kind", "delete", "--target", ".github/workflows/ci.yml", "--json"],
    { cwd, env },
  );
  assert(deny.exitCode === 2, `Expected guard delete workflow exit 2, got ${deny.exitCode}`);

  const bft = runCmd(
    bin,
    ["guard", "bft", "--llm-approve", "5", "--det-fail", "z3-specguard", "--json"],
    { cwd, env },
  );
  assert(bft.exitCode === 2, `Expected BFT deterministic veto exit 2, got ${bft.exitCode}`);

  const esc = runCmd(
    bin,
    [
      "escalate",
      "assess",
      "--title",
      "Add feature",
      "--files",
      "2",
      "--lines",
      "40",
      "--formal",
      "--twin",
      "--signed",
      "--json",
    ],
    { cwd, env },
  );
  assert(esc.exitCode === 0, `escalate assess failed: ${esc.stderr}`);

  const mcp = runCmd(bin, ["mcp-server", "--describe"], { cwd, env });
  assert(mcp.exitCode === 0, `mcp-server --describe failed: ${mcp.stderr}`);
  const mcpJson = JSON.parse(mcp.stdout) as { ready?: boolean; tools?: string[] };
  assert(
    mcpJson.ready === true && (mcpJson.tools?.length ?? 0) >= 5,
    `Bad mcp-server: ${mcp.stdout}`,
  );

  const card = runCmd(bin, ["agent-card", "--url", "http://127.0.0.1:8787"], { cwd, env });
  assert(card.exitCode === 0, `agent-card failed: ${card.stderr}`);
  const cardJson = JSON.parse(card.stdout) as { version?: string; protocolVersion?: string };
  assert(
    cardJson.version === version && cardJson.protocolVersion === "1.0.0",
    `Bad card: ${card.stdout}`,
  );
  console.log(
    "✓ Installed CLI v6.0 E2E green (version, Z3 5/5, RefineAct, BFT veto, escalate, MCP, A2A)",
  );
}

async function main(): Promise<void> {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as {
    version: string;
  };
  const workDir = mkdtempSync(join(tmpdir(), "sw-pack-verify-"));
  const homeDir = join(workDir, "home");
  const prefixDir = join(workDir, "prefix");
  const packDir = join(workDir, "pack");
  const emptyDir = join(workDir, "empty-cwd");
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(prefixDir, { recursive: true });
  mkdirSync(packDir, { recursive: true });
  mkdirSync(emptyDir, { recursive: true });

  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) env[k] = v;
  }
  env.HOME = homeDir;
  env.SHIPWRIGHT_STATE_DIR = join(homeDir, ".shipwright");

  try {
    const packOut = execFileSync("npm", ["pack", "--pack-destination", packDir], {
      cwd: REPO_ROOT,
      env,
      encoding: "utf8",
    })
      .trim()
      .split("\n")
      .pop();
    assert(packOut, "npm pack did not output tarball filename");
    const tgzPath = join(packDir, packOut ?? "");
    auditTarballEntries(tgzPath);

    execFileSync("npm", ["install", "-g", "--prefix", prefixDir, tgzPath], {
      cwd: emptyDir,
      env,
      stdio: "pipe",
      timeout: 120_000,
    });
    const bin = join(prefixDir, "bin", "shipwright");
    verifyInstalledCli(bin, emptyDir, env, pkg.version);
    await verifyDashboardLifecycle(bin, emptyDir, env, pkg.version);
    console.log(`✓ pack:verify PASSED for shipwright-cli@${pkg.version}`);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

await main();

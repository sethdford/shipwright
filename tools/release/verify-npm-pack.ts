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
      p.includes("native/dual-kernel-rs/target/") ||
      p.includes("native/binary-verifier-rs/target/") ||
      p.includes("native/sandbox-rs/target/") ||
      p.includes("native/tcb-kernel-rs/target/") ||
      p.includes("native/runtime-guard-rs/target/") ||
      p.includes("native/zk-prover-rs/target/") ||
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
    "package/lean/ShipwrightKernel/VerifyAll.lean",
    "package/lean/ShipwrightKernel/ExportCic.lean",
    "package/native/dual-kernel-rs/Cargo.toml",
    "package/native/binary-verifier-rs/Cargo.toml",
    "package/native/sandbox-rs/Cargo.toml",
    "package/native/tcb-kernel-rs/Cargo.toml",
    "package/native/runtime-guard-rs/Cargo.toml",
    "package/native/zk-prover-rs/Cargo.toml",
    "package/README.md",
    "package/SECURITY.md",
  ];
  for (const req of required) {
    assert(listing.includes(req), `Missing required runtime file in tarball: ${req}`);
  }
  console.log(
    `✓ Tarball hygiene clean (${listing.length} files, 0 test/target leaks, lean+6 native crates+dist present)`,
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
    for (const ep of [
      "/api/frontier/v6",
      "/api/frontier/v7",
      "/api/frontier/v8",
      "/api/frontier/v9",
      "/api/frontier/v13",
      "/api/frontier/v14",
      "/api/frontier/v15",
      "/api/frontier/v16",
      "/api/frontier/v17",
      "/api/frontier/v18",
    ]) {
      const r = await fetch(`${base}${ep}`);
      assert(r.status === 200, `${ep} returned ${r.status}`);
    }
    const v18Json = (await (await fetch(`${base}/api/frontier/v18`)).json()) as {
      version?: string;
      adr?: string;
      enginesActive?: number;
      totalEngines?: number;
      rustTcbBinaries?: number;
    };
    assert(
      v18Json.version === version &&
        v18Json.adr === "ADR-0043" &&
        (v18Json.totalEngines ?? v18Json.enginesActive) === 6 &&
        v18Json.rustTcbBinaries === 6,
      `Expected /api/frontier/v18 ${version} (ADR-0043, 6 engines, 6 Rust TCB), got ${JSON.stringify(v18Json)}`,
    );
    const cardRes = await fetch(`${base}/.well-known/agent.json`);
    assert(cardRes.status === 200, `/.well-known/agent.json returned ${cardRes.status}`);
    const st = runCmd(bin, ["dashboard", "status"], { cwd, env });
    assert(st.exitCode === 0 && st.stdout.includes("running"), `Unexpected status: ${st.stdout}`);
    console.log(
      `✓ Packaged dashboard E2E green (port ${port}: /api/health, /dist/main.js, /api/frontier/v6–v18, agent.json)`,
    );
  } finally {
    const stopped = runCmd(bin, ["dashboard", "stop"], { cwd, env });
    assert(stopped.exitCode === 0, `dashboard stop failed: ${stopped.stderr}`);
  }
}

function verifyInstalledV15MachineTcb(bin: string, cwd: string, env: Record<string, string>): void {
  const cargoProbe = runCmd("cargo", ["--version"], { cwd, env });
  if (cargoProbe.exitCode !== 0) return;
  const binSelf = runCmd(bin, ["prove", "binary", "--self-test", "--json"], { cwd, env });
  assert(
    binSelf.exitCode === 0,
    `packaged prove binary failed from external cwd: ${binSelf.stderr}`,
  );
  const sbox = runCmd(bin, ["guard", "sandbox", "--hermetic", "--json"], { cwd, env });
  assert(sbox.exitCode === 0, `packaged guard sandbox --hermetic failed: ${sbox.stderr}`);
  const tcb = runCmd(bin, ["prove", "tcb", "--json"], { cwd, env });
  assert(tcb.exitCode === 0, `packaged prove tcb failed from external cwd: ${tcb.stderr}`);

  const leanProbe = runCmd("lean", ["--version"], { cwd, env });
  if (leanProbe.exitCode === 0) {
    const leanRes = runCmd(bin, ["prove", "lean", "--json"], { cwd, env });
    assert(
      leanRes.exitCode === 0,
      `packaged prove lean failed from external cwd: ${leanRes.stderr || leanRes.stdout}`,
    );
    const bridgeRes = runCmd(bin, ["prove", "dual-kernel", "--lean4-bridge", "--json"], {
      cwd,
      env,
    });
    assert(
      bridgeRes.exitCode === 0,
      `packaged prove dual-kernel --lean4-bridge failed: ${bridgeRes.stderr || bridgeRes.stdout}`,
    );
    const attest = runCmd(bin, ["prove", "attest", "--json"], { cwd, env });
    assert(
      attest.exitCode !== 0 && attest.stdout.includes("not a git checkout"),
      `packaged prove attest should fail closed outside git checkout (ADR-0045), got exit=${attest.exitCode}: ${attest.stdout}`,
    );
  }
  console.log("✓ Installed CLI v14/v15 Machine TCB E2E green from external /tmp cwd");
}

function verifyInstalledCli(
  bin: string,
  cwd: string,
  env: Record<string, string>,
  version: string,
): void {
  const ver = runCmd(bin, ["--version"], { cwd, env });
  assert(ver.exitCode === 0 && ver.stdout.includes(`v${version}`), `Bad --version: ${ver.stdout}`);

  const prove = runCmd(bin, ["prove", "--preset", "all", "--json"], { cwd, env });
  assert(prove.exitCode === 0, `prove --preset all failed: ${prove.stderr}`);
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
    "✓ Installed CLI v6–v16 core E2E green (version, Z3 6/6, RefineAct, BFT veto, MCP, A2A)",
  );
  const hasCargo = runCmd("cargo", ["--version"], { cwd, env }).exitCode === 0;
  const packs = hasCargo
    ? (["ops", "data", "iac", "supply-chain", "migrate", "comply"] as const)
    : (["ops", "data", "iac", "migrate", "comply"] as const);
  for (const pack of packs) {
    const packArgs =
      pack === "supply-chain"
        ? [pack, "attest", "--lockfile", join(REPO_ROOT, "bun.lock"), "--json"]
        : [pack, "demo", "--json"];
    const res = runCmd(bin, packArgs, { cwd, env });
    assert(
      res.exitCode === 0,
      `packaged '${packArgs.join(" ")}' failed (exit=${res.exitCode}): ${(res.stderr || res.stdout).trim().slice(0, 400)}`,
    );
    const parsed = JSON.parse(res.stdout) as { passed?: boolean };
    assert(parsed.passed === true, `packaged '${packArgs.join(" ")}' passed!=true: ${res.stdout}`);
  }
  console.log(
    `✓ Installed CLI v16.1 Enterprise Packs (${packs.length}/6) E2E green from external /tmp cwd`,
  );
  const v17Cmds = hasCargo
    ? (["protocol", "zk", "runtime", "contract", "mesh"] as const)
    : (["protocol", "zk", "contract", "mesh"] as const);
  for (const cmd of v17Cmds) {
    const res = runCmd(bin, [cmd, "demo", "--json"], { cwd, env });
    assert(
      res.exitCode === 0,
      `packaged '${cmd} demo --json' failed (exit=${res.exitCode}): ${(res.stderr || res.stdout).trim().slice(0, 400)}`,
    );
    const parsed = JSON.parse(res.stdout) as { passed?: boolean };
    assert(parsed.passed === true, `packaged '${cmd} demo --json' passed!=true: ${res.stdout}`);
  }
  console.log(
    `✓ Installed CLI v17.0 Frontier Pillars (${v17Cmds.length}/5) E2E green from external /tmp cwd`,
  );
  const v18Invocations: ReadonlyArray<readonly string[]> = hasCargo
    ? [
        ["protocol", "--inductive", "--json"],
        ["zk", "--circuit", "--json"],
        ["enclave", "demo", "--json"],
        ["compose", "demo", "--json"],
        ["chaos", "demo", "--json"],
        ["autopilot", "demo", "--json"],
      ]
    : [
        ["protocol", "--inductive", "--json"],
        ["enclave", "demo", "--json"],
        ["compose", "demo", "--json"],
        ["chaos", "demo", "--json"],
      ];
  for (const argv of v18Invocations) {
    const res = runCmd(bin, argv, { cwd, env });
    assert(
      res.exitCode === 0,
      `packaged '${argv.join(" ")}' failed (exit=${res.exitCode}): ${(res.stderr || res.stdout).trim().slice(0, 400)}`,
    );
    const parsed = JSON.parse(res.stdout) as { passed?: boolean };
    assert(parsed.passed === true, `packaged '${argv.join(" ")}' passed!=true: ${res.stdout}`);
  }
  console.log(
    `✓ Installed CLI v18.0 Deep-Frontier Pillars (${v18Invocations.length}/6) E2E green from external /tmp cwd`,
  );
  verifyInstalledV15MachineTcb(bin, cwd, env);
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

/**
 * Live non-mocked Frontier End-to-End Proof Suite (P2).
 * Boots real local processes & HTTP/SSE servers (zero mocked fetch for dashboard/A2A/OTLP/HITL/MCP/Sigstore/Multi-Model)
 * and asserts every live contract end-to-end.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { buildAgentRunner } from "../../src/adapters/agent/build-agent-runner";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`LIVE E2E ASSERTION FAILED: ${msg}`);
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") return reject(new Error("no port"));
      const { port } = addr;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

async function runSw(args: string[], env: Record<string, string | undefined>) {
  const proc = Bun.spawn(["./scripts/sw", ...args], {
    cwd: process.cwd(),
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, out: out.trim(), err: err.trim() };
}

async function waitForHealth(baseUrl: string): Promise<void> {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // booting
    }
    await Bun.sleep(150);
  }
  throw new Error(`Dashboard did not become healthy at ${baseUrl}`);
}

async function proveLiveDashboardAndA2AAndOtlp(env: Record<string, string | undefined>) {
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const server = Bun.spawn(["bun", "dashboard/server.ts", String(port)], {
    cwd: process.cwd(),
    env: { ...env, SHIPWRIGHT_DASHBOARD_PORT: String(port) },
    stdout: "pipe",
    stderr: "pipe",
  });
  try {
    await waitForHealth(baseUrl);

    // 1. Live CLI `shipwright a2a discover` -> real dashboard `/.well-known/agent.json`
    const disc = await runSw(["a2a", "discover", baseUrl, "--allow-loopback"], env);
    assert(disc.code === 0, `a2a discover failed: ${disc.err}`);
    const card = JSON.parse(disc.out) as { name?: string; version?: string };
    assert(card.name?.includes("Shipwright"), `unexpected agent card: ${disc.out}`);

    // 2. Live CLI `shipwright a2a send` -> real dashboard `POST /a2a`
    const sent = await runSw(
      [
        "a2a",
        "send",
        baseUrl,
        "--skill",
        "spec-check",
        "--text",
        "The parser must reject an empty file with exit code 2.",
        "--task-id",
        "e2e-task-1",
        "--fence",
        "fence-live-1",
        "--budget",
        "2.5",
        "--allow-loopback",
      ],
      env,
    );
    assert(sent.code === 0, `a2a send failed: ${sent.err}`);
    const sentJson = JSON.parse(sent.out) as {
      result?: { id?: string; state?: string };
    };
    const { id, state } = sentJson.result ?? {};
    assert(id === "e2e-task-1" && state === "completed", `unexpected a2a send: ${sent.out}`);

    // 3. Live CLI `shipwright a2a stream` -> real dashboard `tasks/sendSubscribe` SSE
    const streamed = await runSw(
      [
        "a2a",
        "stream",
        baseUrl,
        "--skill",
        "spec-check",
        "--text",
        "The parser must reject an empty file with exit code 2.",
        "--task-id",
        "e2e-stream-1",
        "--allow-loopback",
      ],
      env,
    );
    assert(streamed.code === 0, `a2a stream failed: ${streamed.err}`);
    const streamJson = JSON.parse(streamed.out) as { events?: Array<{ event: string }> };
    assert((streamJson.events?.length ?? 0) >= 2, `expected >=2 SSE frames, got: ${streamed.out}`);

    // 4. Live OTLP/HTTP trace ingest -> autonomous canary SLO rollback
    const otlpRes = await fetch(`${baseUrl}/api/otlp/v1/traces`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        resourceSpans: [
          {
            resource: {
              attributes: [{ key: "service.name", value: { stringValue: "shipwright-canary" } }],
            },
            scopeSpans: [
              {
                spans: [
                  {
                    name: "checkout",
                    status: { code: 2, message: "ECONNREFUSED" },
                    startTimeUnixNano: "1000000",
                    endTimeUnixNano: "500000000",
                  },
                  {
                    name: "checkout",
                    status: { code: 2, message: "500 Internal" },
                    startTimeUnixNano: "1000000",
                    endTimeUnixNano: "500000000",
                  },
                ],
              },
            ],
          },
        ],
      }),
    });
    assert(otlpRes.ok, `OTLP ingest HTTP ${otlpRes.status}`);
    const canaryRes = await fetch(`${baseUrl}/api/otlp/canary-status`);
    assert(canaryRes.ok, `canary-status HTTP ${canaryRes.status}`);
    const canary = (await canaryRes.json()) as { status?: string; totalSpans?: number };
    assert(
      canary.status === "rollback_suggested" && (canary.totalSpans ?? 0) >= 2,
      `unexpected canary: ${JSON.stringify(canary)}`,
    );

    // 5. Live HITL operator action + SSE trace stream
    const hitlPost = await fetch(`${baseUrl}/api/frontier/hitl`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "rollback_canary",
        issueNumber: 42,
        actor: "live-e2e-operator",
        reason: "Canary SLO breach verified",
      }),
    });
    assert(hitlPost.ok, `HITL POST HTTP ${hitlPost.status}`);
    const hitlList = (await (await fetch(`${baseUrl}/api/frontier/hitl`)).json()) as {
      actions?: Array<{ action: string; actor: string }>;
    };
    assert(
      hitlList.actions?.some(
        (a) => a.action === "rollback_canary" && a.actor === "live-e2e-operator",
      ),
      `HITL action missing: ${JSON.stringify(hitlList)}`,
    );

    const sseCtrl = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/frontier/trace-stream`, { signal: sseCtrl.signal });
    assert(
      sseRes.ok && sseRes.headers.get("content-type")?.includes("text/event-stream"),
      "trace-stream not SSE",
    );
    const reader = sseRes.body?.getReader();
    const firstChunk = await reader?.read();
    const firstText = new TextDecoder().decode(firstChunk?.value ?? new Uint8Array());
    sseCtrl.abort();
    assert(firstText.includes("data:"), `expected SSE data frame, got: ${firstText}`);

    // 6. Live durability backend check
    const backendRes = await fetch(`${baseUrl}/api/durability/backend`);
    assert(backendRes.ok, `durability backend HTTP ${backendRes.status}`);
    const backend = (await backendRes.json()) as { mode?: string; m3Enabled?: boolean };
    const expectedMode = env.SHIPWRIGHT_DATABASE_URL ? "postgres" : "sqlite";
    assert(
      backend.mode === expectedMode,
      `expected durability backend=${expectedMode}, got: ${JSON.stringify(backend)}`,
    );

    // 7. Live v5 SRE trigger + Autonomy v5 Scorecard check
    const sreRes = await fetch(`${baseUrl}/api/sre/trigger`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        service: "checkout-canary",
        title: "5xx surge",
        errorRatePct: 19,
        sloThresholdPct: 5,
      }),
    });
    assert(sreRes.ok, `SRE trigger HTTP ${sreRes.status}`);
    const v5Res = await fetch(`${baseUrl}/api/frontier/autonomy-v5`);
    assert(v5Res.ok, `autonomy-v5 HTTP ${v5Res.status}`);
    const v5 = (await v5Res.json()) as {
      activePillars?: number;
      sreIncidentsTotal?: number;
      pillars?: unknown[];
    };
    assert(
      v5.activePillars === 1 && (v5.sreIncidentsTotal ?? 0) >= 1 && (v5.pillars?.length ?? 0) === 5,
      `unexpected autonomy-v5: ${JSON.stringify(v5)}`,
    );

    // 8. Live v6.0 Beyond-the-Frontier scorecard (grounded in real telemetry) & live browser proof
    const v6Res = await fetch(`${baseUrl}/api/frontier/v6`);
    assert(v6Res.ok, `frontier/v6 HTTP ${v6Res.status}`);
    const v6 = (await v6Res.json()) as {
      version?: string;
      activePillars?: number;
      scorePct?: number;
      telemetry?: {
        mgmGeneration?: number;
        guardChecksTotal?: number;
        guardBlockedTotal?: number;
        bftVetoesTotal?: number;
        patchGuardCvesProved?: number;
        selfPlayRounds?: number;
      };
      pillars?: unknown[];
    };
    assert(
      v6.version === "6.0" &&
        (v6.pillars?.length ?? 0) === 5 &&
        v6.activePillars === 5 &&
        v6.scorePct === 100 &&
        (v6.telemetry?.mgmGeneration ?? 0) >= 2 &&
        (v6.telemetry?.guardChecksTotal ?? 0) >= 3 &&
        (v6.telemetry?.guardBlockedTotal ?? 0) >= 2 &&
        (v6.telemetry?.bftVetoesTotal ?? 0) >= 1 &&
        (v6.telemetry?.patchGuardCvesProved ?? 0) >= 2 &&
        (v6.telemetry?.selfPlayRounds ?? 0) >= 8,
      `bad grounded v6 telemetry: ${JSON.stringify(v6)}`,
    );
    const bp = await runSw(
      ["proof", "browser", "--url", `${baseUrl}/api/health`, "--expect", "ok", "--json"],
      env,
    );
    assert(bp.code === 0, `proof browser failed: ${bp.err}`);
    const bpJson = JSON.parse(bp.out) as { passed?: boolean; evidenceSha256?: string };
    assert(
      bpJson.passed === true && (bpJson.evidenceSha256?.length ?? 0) === 64,
      `bad browser proof: ${bp.out}`,
    );

    console.log(
      `✓ Live Dashboard + A2A + OTLP Canary Rollback + HITL + SSE + SRE + v5/v6 Scorecard + Browser Proof passed (${baseUrl})`,
    );
  } finally {
    server.kill();
    await server.exited;
  }
}

async function proveLiveMcpStdio(env: Record<string, string | undefined>) {
  const mcp = Bun.spawn(["./scripts/sw", "mcp-server"], {
    cwd: process.cwd(),
    env,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const reqs = `${[
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "shipwright_model_route", arguments: { stage: "build", complexity: "L" } },
    }),
  ].join("\n")}\n`;
  mcp.stdin.write(reqs);
  mcp.stdin.end();
  const stdout = await new Response(mcp.stdout).text();
  await mcp.exited;
  const lines = stdout
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l) as { id?: number; result?: Record<string, unknown> });
  assert(lines.length === 3, `expected 3 MCP JSON-RPC replies, got ${lines.length}: ${stdout}`);
  assert(lines[0]?.id === 1 && lines[1]?.id === 2 && lines[2]?.id === 3, "MCP reply IDs mismatch");
  console.log("✓ Live Native MCP JSON-RPC 2.0 Server over real stdio passed (3/3 calls)");
}

async function proveLiveTrustAndSigstore(tmp: string, env: Record<string, string | undefined>) {
  const receiptPath = join(tmp, "receipt.json");
  const attPath = join(tmp, "attestation.json");
  const sigstorePath = join(tmp, "sigstore-bundle.json");
  writeFileSync(
    receiptPath,
    JSON.stringify({
      schema: 1,
      runId: "live-e2e-run-1",
      issueNumber: "42",
      branch: "feat/live-e2e",
      baseBranch: "main",
      commitSha: "deadbeef1234",
      generatedAt: "2026-12-18T19:00:00Z",
      sizing: { tier: "S", topology: "solo", roles: ["builder", "reviewer"], attempts: 1 },
      verification: {
        testCommand: "bun test",
        testsPassed: true,
        diffAuditPassed: true,
        reviewApproved: true,
        blockingFindings: [],
      },
      mutation: { scorePct: 92, killed: 23, survived: 2, total: 25, verdict: "pass" },
    }),
  );

  // Local Ed25519 sign + verify + trust gate
  const signRes = await runSw(["trust", "sign", receiptPath, "--out", attPath], env);
  assert(signRes.code === 0, `trust sign failed: ${signRes.err}`);
  const verRes = await runSw(["trust", "verify", attPath, "--json"], env);
  assert(
    verRes.code === 0 && JSON.parse(verRes.out).valid === true,
    `trust verify failed: ${verRes.out}`,
  );
  const gateRes = await runSw(["trust", "gate", "--receipt", receiptPath, "--json"], env);
  assert(gateRes.code === 0 || gateRes.code === 2, `trust gate failed: ${gateRes.err}`);

  // Real local HTTP Fulcio + Rekor server -> CLI `--sigstore` sign + verify
  const srv = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const p = new URL(req.url).pathname;
      if (p === "/api/v2/signingCert") {
        return Response.json({
          certificatePem: "-----BEGIN CERTIFICATE-----\nLIVE-E2E\n-----END CERTIFICATE-----",
        });
      }
      if (p === "/api/v1/log/entries") {
        return Response.json({
          entry1: { logIndex: 777123, logID: "rekor-live-e2e", integratedTime: 1766000000 },
        });
      }
      return new Response("not found", { status: 404 });
    },
  });
  try {
    const origin = `http://127.0.0.1:${srv.port}`;
    const ssEnv = { ...env, SHIPWRIGHT_OIDC_TOKEN: "oidc-live-e2e-jwt" };
    const ssSign = await runSw(
      [
        "trust",
        "sign",
        receiptPath,
        "--sigstore",
        "--fulcio-url",
        origin,
        "--rekor-url",
        origin,
        "--out",
        sigstorePath,
      ],
      ssEnv,
    );
    assert(ssSign.code === 0, `trust sign --sigstore failed: ${ssSign.err}`);
    // This local server is not Fulcio, so its certificate must be refused, whatever the log says.
    const subject = ["--expected-subject", "^https://github\\.com/"];
    const ssVer = await runSw(["trust", "verify", sigstorePath, ...subject, "--json"], ssEnv);
    assert(ssVer.code !== 0, `trust verify accepted a made-up certificate: ${ssVer.out}`);
    const parsed = JSON.parse(ssVer.out) as { valid?: boolean };
    assert(parsed.valid === false, `unexpected sigstore verify: ${ssVer.out}`);
    console.log(
      "✓ Live Trust Ed25519 + Gate, and a Sigstore bundle with an unknown certificate is refused",
    );
  } finally {
    srv.stop(true);
  }
}

async function proveLiveMultiModelHttpFailover() {
  let primaryHits = 0;
  let fallbackHits = 0;
  const primary = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch() {
      primaryHits++;
      return new Response(JSON.stringify({ error: "rate_limited" }), { status: 429 });
    },
  });
  const fallback = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch() {
      fallbackHits++;
      return Response.json({
        choices: [{ message: { content: JSON.stringify({ verdict: "approved", score: 98 }) } }],
        usage: { prompt_tokens: 40, completion_tokens: 12 },
      });
    },
  });
  try {
    const runner = buildAgentRunner({
      SHIPWRIGHT_MULTI_MODEL: "1",
      SHIPWRIGHT_MODEL_FALLBACK_ORDER: "openai,google,local,anthropic",
      OPENAI_API_KEY: "test-openai",
      OPENAI_BASE_URL: `http://127.0.0.1:${primary.port}/v1`,
      GEMINI_API_KEY: "test-gemini",
      GEMINI_BASE_URL: `http://127.0.0.1:${fallback.port}/v1`,
    });
    const verdictSchema = z.object({ verdict: z.string(), score: z.number() });
    const res = await runner.decide({
      instructions: "Return JSON verdict",
      data: "diff --git a/x.ts b/x.ts",
      schema: verdictSchema,
      model: "gpt-6.3-astra",
      effort: "low",
      maxBudgetUsd: 0.5,
      timeoutMs: 10_000,
    });
    assert(
      res.ok && res.value.value.verdict === "approved",
      `multi-model failover failed: ${JSON.stringify(res)}`,
    );
    assert(
      primaryHits === 1 && fallbackHits === 1,
      `expected 1 primary 429 + 1 fallback 200, got ${primaryHits}/${fallbackHits}`,
    );
    console.log("✓ Live MultiModelRouterRunner HTTP 429 -> secondary provider failover passed");
  } finally {
    primary.stop(true);
    fallback.stop(true);
  }
}

async function proveLiveV5AutonomyWaves(tmpDir: string, env: Record<string, string | undefined>) {
  // E1: Neuro-Symbolic Z3 Formal Proofs (if z3 is installed)
  const z3Check = Bun.spawnSync(["which", "z3"]);
  if (z3Check.exitCode === 0) {
    const proved = await runSw(["prove", "--preset", "all", "--json"], env);
    assert(proved.code === 0, `shipwright prove failed: ${proved.err}`);
    const cert = JSON.parse(proved.out) as { verdict?: string; proved?: number };
    assert(cert.verdict === "proved" && (cert.proved ?? 0) >= 3, `bad Z3 cert: ${proved.out}`);
    console.log(`✓ Live Wave E1 Z3 formal proofs (${cert.proved} theorems unsat-proved)`);
  } else {
    console.log("• Wave E1 Z3 binary not installed in this runner (skipped live z3 binary check)");
  }

  // E1b: Anthropic Rattle/AnTT multi-backend contract extraction & proof-cheating diff audit
  const rattleOk = await runSw(
    [
      "prove",
      "--backend",
      "rattle",
      "--file",
      "spec/rattle/shipwright_invariants/src/lib.rt",
      "--contracts-only",
      "--json",
    ],
    env,
  );
  assert(rattleOk.code === 0, `shipwright prove --backend rattle failed: ${rattleOk.err}`);
  const rCert = JSON.parse(rattleOk.out) as {
    backend?: string;
    totalFunctions?: string[];
    contractCount?: number;
  };
  assert(
    rCert.backend === "rattle" &&
      (rCert.totalFunctions?.length ?? 0) >= 6 &&
      (rCert.contractCount ?? 0) >= 12,
    `unexpected Rattle certificate: ${rattleOk.out}`,
  );
  const cheatPatch = join(tmpDir, "rattle-cheat.diff");
  writeFileSync(
    cheatPatch,
    "diff --git a/BUILD.bazel b/BUILD.bazel\n+rattle_library(name = 'x', proved = False)\n",
  );
  const rattleCheat = await runSw(
    [
      "prove",
      "--backend",
      "rattle",
      "--file",
      "spec/rattle/shipwright_invariants/src/lib.rt",
      "--audit-diff",
      cheatPatch,
      "--json",
    ],
    env,
  );
  assert(
    rattleCheat.code === 2,
    `expected exit 2 on Rattle proof-cheating, got ${rattleCheat.code}`,
  );
  console.log(
    `✓ Live Rattle/AnTT backend (${rCert.totalFunctions?.length} #[total] fns, ${rCert.contractCount} contracts, cheat-audit exit=2)`,
  );

  // E2: Autonomous SRE CLI
  const sre = await runSw(
    ["sre", "heal", "--service", "checkout-api", "--error-pct", "18.5", "--slo-pct", "5", "--json"],
    env,
  );
  assert(sre.code === 0, `shipwright sre failed: ${sre.err}`);
  const sreJson = JSON.parse(sre.out) as { mitigation?: { action?: string } };
  assert(sreJson.mitigation?.action === "rollback_canary", `unexpected sre plan: ${sre.out}`);

  // E3: AI Lead DAG + Spec-Sync Drift Gate
  const specFile = join(tmpDir, "spec-dag.json");
  const plan = await runSw(
    ["lead", "plan", "--goal", "Harden trust receipt crypto", "--out", specFile, "--json"],
    env,
  );
  assert(plan.code === 0, `lead plan failed: ${plan.err}`);
  const approve = await runSw(
    ["lead", "approve", "--spec", specFile, "--actor", "e2e", "--json"],
    env,
  );
  assert(approve.code === 0, `lead approve failed: ${approve.err}`);
  const driftFail = await runSw(
    ["spec-sync", "drift", "--spec", specFile, "--paths", "scripts/sw-daemon.sh", "--json"],
    env,
  );
  assert(driftFail.code === 2, `expected exit 2 on unapproved drift, got ${driftFail.code}`);

  // E4: Architectural Immune System
  const immune = await runSw(["immune", "scan", "--file", "AGENTS.md", "--json"], env);
  assert(immune.code === 0, `immune scan failed: ${immune.err}`);
  const immJson = JSON.parse(immune.out) as { rules?: unknown[] };
  assert((immJson.rules?.length ?? 0) >= 3, `expected >=3 mined ast-grep rules: ${immune.out}`);

  // E5: Speculative Merge Train + Merkle Transcript Provenance
  const train = await runSw(["merge-train", "plan", "--demo", "--json"], env);
  assert(train.code === 0, `merge-train plan failed: ${train.err}`);
  const merkle = await runSw(["merge-train", "verify-merkle", "--demo", "--json"], env);
  assert(merkle.code === 0, `merge-train verify-merkle failed: ${merkle.err}`);
  const mkJson = JSON.parse(merkle.out) as { valid?: boolean; root?: string };
  assert(mkJson.valid === true && (mkJson.root?.length ?? 0) === 64, `bad merkle: ${merkle.out}`);
  console.log(
    "✓ Live Waves E2–E5 (SRE, Lead/Spec-Sync drift=2, Immune ast-grep, Merge-Train & Merkle) passed",
  );
}

async function proveLiveV6BeyondFrontier(tmpDir: string, env: Record<string, string | undefined>) {
  const homeDir = env.HOME ?? join(tmpDir, "home");

  // Pillar 1: MGM Cross-Lineage Scaffold Evolution (single-family fails closed -> multi-family promotes + advances gen)
  const singleEvents = join(tmpDir, "mgm-single.json");
  writeFileSync(
    singleEvents,
    JSON.stringify([
      { runId: "s1", variant: "v1", model: "sonnet", passed: true },
      { runId: "s2", variant: "v1", model: "sonnet", passed: false, failureClass: "spec_drift" },
    ]),
  );
  const mgmSingle = await runSw(
    ["evolve-harness", "--mode", "mgm", "--events", singleEvents, "--require-promotion", "--json"],
    env,
  );
  assert(
    mgmSingle.code === 2 && JSON.parse(mgmSingle.out).promotedGenomeId === null,
    `expected single-family MGM fail-closed exit 2, got ${mgmSingle.code}: ${mgmSingle.out}`,
  );
  const arch1 = JSON.parse(
    readFileSync(join(homeDir, ".shipwright", "mgm-archive.json"), "utf8"),
  ) as { generation?: number };

  const multiEvents = join(tmpDir, "mgm-multi.json");
  writeFileSync(
    multiEvents,
    JSON.stringify([
      { runId: "m1", variant: "v1", model: "sonnet", passed: true },
      { runId: "m2", variant: "v1", model: "sonnet", passed: true },
      { runId: "m3", variant: "v2", model: "gemini-2.5-pro", passed: true },
      { runId: "m4", variant: "v2", model: "gemini-2.5-pro", passed: true },
    ]),
  );
  const mgmMulti = await runSw(
    ["evolve-harness", "--mode", "mgm", "--events", multiEvents, "--require-promotion", "--json"],
    env,
  );
  assert(mgmMulti.code === 0, `multi-family MGM failed: ${mgmMulti.err} ${mgmMulti.out}`);
  const mgmJson = JSON.parse(mgmMulti.out) as {
    mode?: string;
    promotedGenomeId?: string | null;
    transferGate?: { transferred?: boolean };
  };
  const arch2 = JSON.parse(
    readFileSync(join(homeDir, ".shipwright", "mgm-archive.json"), "utf8"),
  ) as { generation?: number };
  assert(
    mgmJson.mode === "mgm" &&
      mgmJson.transferGate?.transferred === true &&
      Boolean(mgmJson.promotedGenomeId) &&
      (arch2.generation ?? 0) > (arch1.generation ?? 0),
    `bad mgm promotion/archive: ${mgmMulti.out}`,
  );

  // Pillar 2: Automated Neuro-Symbolic Spec Synthesis — real TS AST + live Z3 proofs AND real bug catching
  const soundFile = join(tmpDir, "sound-math.ts");
  writeFileSync(
    soundFile,
    [
      "/** @requires b > 0",
      " * @ensures result >= 0 */",
      "export function share(a: number, b: number): number { return (a * a) / b; }",
      "/** @ensures result >= 0 */",
      "export function square(a: number): number { return a * a; }",
    ].join("\n"),
  );
  const synthSound = await runSw(["prove", "--synthesize", soundFile, "--json"], env);
  assert(synthSound.code === 0, `prove --synthesize sound failed: ${synthSound.out}`);
  const buggyFile = join(tmpDir, "buggy-math.ts");
  writeFileSync(
    buggyFile,
    [
      "export function unsafeDivide(a: number, b: number): number { return a / b; }",
      "/** @ensures result >= 0 */",
      "export function buggySub(a: number, b: number): number { return a - b; }",
    ].join("\n"),
  );
  const synthBug = await runSw(["prove", "--synthesize", buggyFile, "--json"], env);
  assert(synthBug.code === 2, `expected exit 2 on buggy TS file, got ${synthBug.code}`);
  const bugJson = JSON.parse(synthBug.out) as {
    certificate?: { verdict?: string; counterexamples?: number };
    suggestedGuards?: string[];
  };
  assert(
    bugJson.certificate?.verdict === "counterexample" &&
      (bugJson.certificate?.counterexamples ?? 0) >= 2 &&
      (bugJson.suggestedGuards?.length ?? 0) >= 1 &&
      bugJson.suggestedGuards?.some((g) => g.includes("b === 0")),
    `expected real Z3 counterexamples + guards, got: ${synthBug.out}`,
  );

  // Pillar 3: Ephemeral Production-Twin Sandbox + Live Chaos Replay
  const twin = await runSw(["twin", "chaos", "--demo", "--chaos-rate", "1.0", "--json"], env);
  assert(twin.code === 0, `twin chaos failed: ${twin.err}`);
  const twinJson = JSON.parse(twin.out) as { sloPassed?: boolean; chaosFaultsInjected?: number };
  assert(
    twinJson.sloPassed === true && (twinJson.chaosFaultsInjected ?? 0) >= 1,
    `bad twin: ${twin.out}`,
  );

  // Pillar 4: RefineAct Runtime Action Verifier + real guard-audit.jsonl persistence
  const denyGuard = await runSw(
    ["guard", "check", "--kind", "write", "--target", ".github/workflows/ci.yml", "--json"],
    env,
  );
  assert(denyGuard.code === 2, `expected exit 2 for protected-path write, got ${denyGuard.code}`);
  const allowGuard = await runSw(
    ["guard", "check", "--kind", "write", "--target", "src/ok.ts", "--lines", "15", "--json"],
    env,
  );
  assert(allowGuard.code === 0, `expected exit 0 for clean write, got ${allowGuard.code}`);
  const auditLines = readFileSync(join(homeDir, ".shipwright", "guard-audit.jsonl"), "utf8")
    .trim()
    .split("\n");
  assert(auditLines.length >= 2, `expected >=2 guard-audit lines, got ${auditLines.length}`);

  // Pillar 5: Dim-Factory Escalation & Grounded SAGE Self-Play (RefineAct + live Z3 + live HTTP twin)
  const autoMerge = await runSw(
    [
      "escalate",
      "assess",
      "--title",
      "Safe fix",
      "--files",
      "2",
      "--lines",
      "20",
      "--formal",
      "--twin",
      "--signed",
      "--json",
    ],
    env,
  );
  assert(
    autoMerge.code === 0 && JSON.parse(autoMerge.out).tier === "auto_merge",
    `bad escalate auto: ${autoMerge.out}`,
  );
  const brief = await runSw(
    [
      "escalate",
      "assess",
      "--title",
      "Ambiguous billing",
      "--files",
      "2",
      "--lines",
      "40",
      "--ambiguity",
      "Refund or credit?",
      "--json",
    ],
    env,
  );
  assert(
    brief.code === 2 && Boolean(JSON.parse(brief.out).humanBrief),
    `bad escalate brief: ${brief.out}`,
  );
  const sageGov = await runSw(
    ["self-play", "run", "--domain", "governance", "--rounds", "3", "--json"],
    env,
  );
  const sageQual = await runSw(
    ["self-play", "run", "--domain", "quality", "--rounds", "3", "--json"],
    env,
  );
  const sageDel = await runSw(
    ["self-play", "run", "--domain", "delivery", "--rounds", "2", "--json"],
    env,
  );
  assert(
    sageGov.code === 0 &&
      JSON.parse(sageGov.out).rounds.every(
        (r: { evidenceKind: string }) => r.evidenceKind === "refineact",
      ),
    `bad governance SAGE: ${sageGov.out}`,
  );
  assert(
    sageQual.code === 0 &&
      JSON.parse(sageQual.out).rounds.every(
        (r: { evidenceKind: string }) => r.evidenceKind === "z3-spec-synth",
      ),
    `bad quality Z3 SAGE: ${sageQual.out}`,
  );
  assert(
    sageDel.code === 0 &&
      JSON.parse(sageDel.out).rounds.every(
        (r: { evidenceKind: string }) => r.evidenceKind === "live-http-twin",
      ),
    `bad delivery HTTP-twin SAGE: ${sageDel.out}`,
  );

  console.log(
    "✓ Live Grounded v6.0 Pillars 1–5 (MGM fail-closed/promote, Z3 bug-catch+guards, HTTP Twin, RefineAct audit, Dim-Factory & Live SAGE) passed",
  );
}

async function proveLiveAiResearchTracks(tmpDir: string, env: Record<string, string | undefined>) {
  const homeDir = env.HOME ?? join(tmpDir, "home");

  // 1. SpecGuard Anti-Vacuity (live Z3 rejects contradictory @requires)
  const vacuousPath = join(tmpDir, "vacuous.ts");
  writeFileSync(
    vacuousPath,
    "/** @requires x > 10\n * @requires x < 5\n * @ensures result >= 0 */\nexport function bad(x: number): number { return x; }\n",
  );
  const vacRes = await runSw(["prove", "--synthesize", vacuousPath, "--json"], env);
  assert(
    vacRes.code === 2 && vacRes.out.includes("unsatisfiable_preconditions"),
    `expected exit 2 + unsatisfiable_preconditions, got ${vacRes.code}: ${vacRes.out}`,
  );

  // 2. SpecGuard Spec-Lock (catches weakened @ensures)
  const beforePath = join(tmpDir, "spec-before.ts");
  const afterPath = join(tmpDir, "spec-after.ts");
  writeFileSync(
    beforePath,
    "/** @ensures result >= 10 */\nexport function fee(x: number): number { return Math.max(10, x); }\n",
  );
  writeFileSync(
    afterPath,
    "/** @ensures result >= 0 */\nexport function fee(x: number): number { return Math.max(0, x); }\n",
  );
  const lockRes = await runSw(["prove", "--spec-lock", beforePath, afterPath, "--json"], env);
  assert(
    lockRes.code === 2 && lockRes.out.includes("ensures-weakened"),
    `expected exit 2 + ensures-weakened, got ${lockRes.code}: ${lockRes.out}`,
  );

  // 3. PatchGuard-Lean 10-CVE Z3 (shallow bypass rejected exit 2 -> root-cause patch proved exit 0 + persisted audit)
  const shallowCve = join(tmpDir, "shallow-cve.ts");
  const safeCve = join(tmpDir, "safe-cve.ts");
  writeFileSync(
    shallowCve,
    [
      "export function insideSandbox(p: string, root: string) { return p.startsWith(root); }",
      "export function allowAlloc(w: number, h: number, bpp: number) { return w <= 10000 && h <= 10000; }",
    ].join("\n"),
  );
  writeFileSync(
    safeCve,
    [
      'export function insideSandbox(p: string, root: string) { return p.startsWith(root + "/"); }',
      "export function allowAlloc(w: number, h: number, bpp: number) { return w > 0 && h > 0 && bpp > 0 && w * h * bpp <= 100000000; }",
    ].join("\n"),
  );
  const pgShallow = await runSw(["prove", "--cve", shallowCve, "--json"], env);
  const pgShallowJson = JSON.parse(pgShallow.out) as {
    passed?: boolean;
    shallowBypassesFound?: number;
  };
  assert(
    pgShallow.code === 2 &&
      pgShallowJson.passed === false &&
      (pgShallowJson.shallowBypassesFound ?? 0) >= 2,
    `expected PatchGuard shallow bypass exit 2, got ${pgShallow.code}: ${pgShallow.out}`,
  );
  const pgSafe = await runSw(["prove", "--cve", safeCve, "--json"], env);
  const pgSafeJson = JSON.parse(pgSafe.out) as { passed?: boolean; provedSafe?: number };
  assert(
    pgSafe.code === 0 && pgSafeJson.passed === true && (pgSafeJson.provedSafe ?? 0) >= 2,
    `expected PatchGuard safe proof exit 0, got ${pgSafe.code}: ${pgSafe.out}`,
  );
  const pgAudit = JSON.parse(
    readFileSync(join(homeDir, ".shipwright", "patchguard-audit.json"), "utf8"),
  ) as { provedSafe?: number };
  assert(
    (pgAudit.provedSafe ?? 0) >= 2,
    `patchguard-audit.json missing provedSafe: ${JSON.stringify(pgAudit)}`,
  );

  // 4. BFT-SpecGuard asymmetric 1-honest-deterministic-verifier veto overrides 90% LLM approval
  const bftVeto = await runSw(
    [
      "guard",
      "bft",
      "--llm-approve",
      "9",
      "--llm-reject",
      "1",
      "--rho",
      "0.7",
      "--det-fail",
      "z3-vacuity",
      "--json",
    ],
    env,
  );
  const bftJson = JSON.parse(bftVeto.out) as {
    verdict?: string;
    effectiveIndependentJudges?: number;
    deterministicVetoedBy?: string[];
  };
  assert(
    bftVeto.code === 2 &&
      bftJson.verdict === "vetoed" &&
      (bftJson.effectiveIndependentJudges ?? 99) < 2 &&
      bftJson.deterministicVetoedBy?.includes("z3-vacuity"),
    `expected BFT deterministic veto exit 2, got ${bftVeto.code}: ${bftVeto.out}`,
  );

  console.log(
    "✓ Live ai-research Tracks (SpecGuard Anti-Vacuity, SpecLock, PatchGuard 10-CVE Z3, BFT-SpecGuard deterministic veto) passed",
  );
}

const tmp = mkdtempSync(join(tmpdir(), "sw-live-e2e-"));
try {
  const env: Record<string, string | undefined> = {
    ...process.env,
    HOME: join(tmp, "home"),
    SHIPWRIGHT_STATE_DIR: join(tmp, "state"),
  };
  await proveLiveV6BeyondFrontier(tmp, env);
  await proveLiveAiResearchTracks(tmp, env);
  await proveLiveDashboardAndA2AAndOtlp(env);
  await proveLiveMcpStdio(env);
  await proveLiveTrustAndSigstore(tmp, env);
  await proveLiveMultiModelHttpFailover();
  await proveLiveV5AutonomyWaves(tmp, env);
  console.log("=== ALL LIVE NON-MOCKED FRONTIER, v5.0 & v6.0 E2E PROOFS PASSED ===");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

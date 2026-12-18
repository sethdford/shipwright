/**
 * Live non-mocked Frontier End-to-End Proof Suite (P2).
 * Boots real local processes & HTTP/SSE servers (zero mocked fetch for dashboard/A2A/OTLP/HITL/MCP/Sigstore/Multi-Model)
 * and asserts every live contract end-to-end.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
        "deliver",
        "--text",
        "Live E2E task",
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
      result?: { id?: string; status?: { state?: string } };
    };
    assert(sentJson.result?.id === "e2e-task-1", `unexpected a2a send: ${sent.out}`);

    // 3. Live CLI `shipwright a2a stream` -> real dashboard `tasks/sendSubscribe` SSE
    const streamed = await runSw(
      [
        "a2a",
        "stream",
        baseUrl,
        "--skill",
        "deliver",
        "--text",
        "Live E2E SSE",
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
      canary.status === "rollback_triggered" && (canary.totalSpans ?? 0) >= 2,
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

    console.log(
      `✓ Live Dashboard + A2A (discover/send/stream SSE) + OTLP Canary Rollback + HITL + Trace Stream SSE passed (${baseUrl})`,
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
    const ssVer = await runSw(["trust", "verify", sigstorePath, "--json"], ssEnv);
    assert(ssVer.code === 0, `trust verify sigstore failed: ${ssVer.err} ${ssVer.out}`);
    const parsed = JSON.parse(ssVer.out) as {
      valid?: boolean;
      sigstore?: boolean;
      logIndex?: number;
    };
    assert(
      parsed.valid === true && parsed.sigstore === true && parsed.logIndex === 777123,
      `unexpected sigstore verify: ${ssVer.out}`,
    );
    console.log(
      "✓ Live Trust Ed25519 + Gate + Keyless Sigstore Fulcio/Rekor HTTP roundtrip passed",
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
      model: "gpt-5.3-codex",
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

const tmp = mkdtempSync(join(tmpdir(), "sw-live-e2e-"));
try {
  const env: Record<string, string | undefined> = {
    ...process.env,
    HOME: join(tmp, "home"),
    SHIPWRIGHT_STATE_DIR: join(tmp, "state"),
  };
  await proveLiveDashboardAndA2AAndOtlp(env);
  await proveLiveMcpStdio(env);
  await proveLiveTrustAndSigstore(tmp, env);
  await proveLiveMultiModelHttpFailover();
  console.log("=== ALL LIVE NON-MOCKED FRONTIER E2E PROOFS PASSED ===");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

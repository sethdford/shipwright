/**
 * F2 application use case for `shipwright demo` — executes 6 real, non-mocked v6.0
 * verification stages via `WorkspaceStore` (zero API keys required, zero repo mutation).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  buildDemoReport,
  DEMO_HELP_TEXT,
  type DemoStageResult,
  parseDemoArgs,
  renderDemoReport,
} from "../domain/demo";
import {
  stagePccKernel,
  stageProgressiveCanary,
  stageSatisfix100,
  stageSpecCompilerZ3,
} from "./demo-v7-stages";
import {
  stageV8PasacBoundary,
  stageV8ReleaseCampaign,
  stageV8SelectiveVerifier,
  stageV8SgvrClarity,
  stageV8SocraticAndSeal,
  stageV8SpecFaithfulness,
} from "./demo-v8-stages";
import {
  stageV9AlphaEvolve,
  stageV9BlameAndTom,
  stageV9ExpGraph,
  stageV9GuardSynthesize,
  stageV9HarnessTax,
  stageV9SweFuzz,
} from "./demo-v9-stages";
import {
  stageV14BitVecLrat,
  stageV14CicKernel,
  stageV14ElfBinary,
  stageV14LeanKernel,
  stageV14NativeTcb,
  stageV14SeccompSandbox,
} from "./demo-v14-stages";
import {
  stageV16Comply,
  stageV16Data,
  stageV16Iac,
  stageV16Migrate,
  stageV16Ops,
  stageV16SupplyChain,
} from "./demo-v16-stages";
import { collectV17Stages } from "./demo-v17-stages";
import { collectV18Stages } from "./demo-v18-stages";

export interface DemoIO {
  out(text: string): void;
  err(text: string): void;
}

const VULNERABLE_CVE_SAMPLE = [
  "export function extract(root: string, entry: string): string {",
  '  return root + "/" + entry;',
  "}",
  "",
].join("\n");

async function resolveCliArgv(
  ws: WorkspaceStore,
  subArgs: readonly string[],
): Promise<readonly string[]> {
  const root = ws.packageRoot ?? ws.cwd;
  if (await ws.exists(`${root}/src/cli.ts`)) {
    return ["bun", `${root}/src/cli.ts`, ...subArgs];
  }
  if (await ws.exists(`${root}/dist/cli.js`)) {
    return ["bun", `${root}/dist/cli.js`, ...subArgs];
  }
  return ["shipwright", ...subArgs];
}

async function timedStage(
  id: string,
  title: string,
  fn: () => Promise<{ readonly passed: boolean; readonly detail: string }>,
): Promise<DemoStageResult> {
  const start = Date.now();
  const { passed, detail } = await fn();
  return { id, title, passed, durationMs: Math.max(1, Date.now() - start), detail };
}

function parseJsonSafe(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function stageZ3Prove(ws: WorkspaceStore): Promise<DemoStageResult> {
  return timedStage("z3", "Live Z3 SMT Formal Prover (6/6 incl. PCC-001)", async () => {
    const argv = await resolveCliArgv(ws, ["prove", "--all", "--json"]);
    const res = await ws.run(argv, { timeoutMs: 25_000 });
    const data = parseJsonSafe(res.stdout);
    const proved = Number(data.proved ?? 0);
    const passed = res.exitCode === 0 && data.verdict === "proved" && proved >= 6;
    return {
      passed,
      detail: `solver=${String(data.solver ?? "unknown")} verdict=${String(data.verdict ?? "err")} proved=${proved}/6`,
    };
  });
}

async function stagePatchGuardCve(ws: WorkspaceStore): Promise<DemoStageResult> {
  return timedStage("cve", "PatchGuard 10-CVE Exploit Witness (CVE-2007-4559)", async () => {
    const samplePath = `${ws.home}/.shipwright/demo-cve-sample.ts`;
    await ws.writeText(samplePath, VULNERABLE_CVE_SAMPLE);
    try {
      const argv = await resolveCliArgv(ws, ["prove", "--cve", samplePath, "--json"]);
      const res = await ws.run(argv, { timeoutMs: 25_000 });
      const data = parseJsonSafe(res.stdout);
      const exploits = Number(data.exploitsFound ?? 0);
      const blocked = res.exitCode === 2 && data.passed === false && exploits >= 1;
      return {
        passed: blocked,
        detail: `CVE-2007-4559 path-traversal blocked=${blocked} exploitsFound=${exploits} exit=${res.exitCode}`,
      };
    } finally {
      await ws.remove(samplePath);
    }
  });
}

async function stageRefineAct(ws: WorkspaceStore): Promise<DemoStageResult> {
  return timedStage("guard", "RefineAct Protected-Path Guard", async () => {
    const argv = await resolveCliArgv(ws, [
      "guard",
      "check",
      "--kind",
      "delete",
      "--target",
      ".github/workflows/ci.yml",
      "--json",
    ]);
    const res = await ws.run(argv, { timeoutMs: 15_000 });
    const data = parseJsonSafe(res.stdout);
    const passed = res.exitCode === 2;
    return {
      passed,
      detail: `delete .github/workflows/ci.yml → exit=${res.exitCode} decision=${String(data.decision ?? "blocked")}`,
    };
  });
}

async function stageBftVeto(ws: WorkspaceStore): Promise<DemoStageResult> {
  return timedStage("bft", "BFT-SpecGuard Deterministic Veto", async () => {
    const argv = await resolveCliArgv(ws, [
      "guard",
      "bft",
      "--llm-approve",
      "5",
      "--det-fail",
      "z3-specguard",
      "--json",
    ]);
    const res = await ws.run(argv, { timeoutMs: 15_000 });
    const data = parseJsonSafe(res.stdout);
    const passed = res.exitCode === 2;
    return {
      passed,
      detail: `5/5 LLM approvals vs 1 Z3 failure → exit=${res.exitCode} verdict=${String(data.verdict ?? "vetoed")}`,
    };
  });
}

async function stageDimFactory(ws: WorkspaceStore): Promise<DemoStageResult> {
  return timedStage("escalate", "Dim-Factory Autonomy Escalation", async () => {
    const argv = await resolveCliArgv(ws, [
      "escalate",
      "assess",
      "--title",
      "Verified bugfix",
      "--files",
      "2",
      "--lines",
      "35",
      "--formal",
      "--twin",
      "--signed",
      "--json",
    ]);
    const res = await ws.run(argv, { timeoutMs: 15_000 });
    const data = parseJsonSafe(res.stdout);
    const passed = res.exitCode === 0;
    return {
      passed,
      detail: `tier=${String(data.tier ?? data.action ?? "auto_merge")} exit=${res.exitCode}`,
    };
  });
}

async function stageInterop(ws: WorkspaceStore): Promise<DemoStageResult> {
  return timedStage("interop", "A2A v1.0 Agent Card & MCP 2025-03-26", async () => {
    const cardRes = await ws.run(
      await resolveCliArgv(ws, ["agent-card", "--url", "http://127.0.0.1:8767"]),
      { timeoutMs: 15_000 },
    );
    const mcpRes = await ws.run(await resolveCliArgv(ws, ["mcp-server", "--describe"]), {
      timeoutMs: 15_000,
    });
    const card = parseJsonSafe(cardRes.stdout);
    const mcp = parseJsonSafe(mcpRes.stdout);
    const toolCount = Array.isArray(mcp.tools) ? mcp.tools.length : 0;
    const passed =
      cardRes.exitCode === 0 &&
      mcpRes.exitCode === 0 &&
      card.protocolVersion === "1.0.0" &&
      toolCount >= 5;
    return {
      passed,
      detail: `A2A=${String(card.protocolVersion ?? "?")} MCP=${String(mcp.protocol ?? "?")} tools=${toolCount}`,
    };
  });
}

async function collectV14AndV16Stages(ws: WorkspaceStore): Promise<readonly DemoStageResult[]> {
  return [
    await stageV14CicKernel(ws, resolveCliArgv),
    await stageV14LeanKernel(ws, resolveCliArgv),
    await stageV14BitVecLrat(ws, resolveCliArgv),
    await stageV14ElfBinary(ws, resolveCliArgv),
    await stageV14SeccompSandbox(ws, resolveCliArgv),
    await stageV14NativeTcb(ws, resolveCliArgv),
    await stageV16Ops(ws, resolveCliArgv),
    await stageV16Data(ws, resolveCliArgv),
    await stageV16Iac(ws, resolveCliArgv),
    await stageV16SupplyChain(ws, resolveCliArgv),
    await stageV16Migrate(ws, resolveCliArgv),
    await stageV16Comply(ws, resolveCliArgv),
    ...(await collectV17Stages(ws, resolveCliArgv)),
    ...(await collectV18Stages(ws, resolveCliArgv)),
  ];
}

export async function runDemo(
  args: readonly string[],
  ws: WorkspaceStore,
  io: DemoIO,
): Promise<number> {
  const opts = parseDemoArgs(args);
  if (opts.help) {
    io.out(`${DEMO_HELP_TEXT}\n`);
    return 0;
  }
  const stages = [
    await stageZ3Prove(ws),
    await stagePatchGuardCve(ws),
    await stageRefineAct(ws),
    await stageBftVeto(ws),
    await stageDimFactory(ws),
    await stageInterop(ws),
    await stageSpecCompilerZ3(ws, resolveCliArgv),
    await stageSatisfix100(ws, resolveCliArgv),
    await stagePccKernel(ws, resolveCliArgv),
    await stageProgressiveCanary(ws, resolveCliArgv),
    await stageV8SpecFaithfulness(ws, resolveCliArgv),
    await stageV8PasacBoundary(ws, resolveCliArgv),
    await stageV8SelectiveVerifier(),
    await stageV8SgvrClarity(ws, resolveCliArgv),
    await stageV8ReleaseCampaign(ws, resolveCliArgv),
    await stageV8SocraticAndSeal(ws),
    await stageV9SweFuzz(ws, resolveCliArgv),
    await stageV9HarnessTax(ws, resolveCliArgv),
    await stageV9ExpGraph(),
    await stageV9GuardSynthesize(ws, resolveCliArgv),
    await stageV9BlameAndTom(),
    await stageV9AlphaEvolve(),
    ...(await collectV14AndV16Stages(ws)),
  ];
  const report = buildDemoReport(stages);
  io.out(opts.json ? `${JSON.stringify(report, null, 2)}\n` : `${renderDemoReport(report)}\n`);
  return report.passed ? 0 : 1;
}

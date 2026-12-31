/**
 * `shipwright demo`: twelve live checks of Shipwright itself, through `WorkspaceStore`. It needs no API
 * key and changes no repository.
 */
import { parseObject } from "../../../shared/kernel/json";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  buildDemoReport,
  DEMO_HELP_TEXT,
  type DemoStageResult,
  parseDemoArgs,
  renderDemoReport,
} from "../domain/demo";
import { stageNeeding, timedStage } from "./demo-stage";
import { stageV8SelectiveVerifier, stageV8SocraticAndSeal } from "./demo-v8-stages";
import { stageV9AlphaEvolve, stageV9ExpGraph } from "./demo-v9-stages";
import {
  stageV14BitVecLrat,
  stageV14CicKernel,
  stageV14ElfBinary,
  stageV14LeanKernel,
  stageV14NativeTcb,
} from "./demo-v14-stages";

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
  return ["shipwright", ...subArgs];
}

async function stageZ3Prove(ws: WorkspaceStore): Promise<DemoStageResult> {
  return timedStage("z3", "Live Z3 SMT Formal Prover (6/6 incl. PCC-001)", async () => {
    const argv = await resolveCliArgv(ws, ["prove", "--json"]);
    const res = await ws.run(argv, { timeoutMs: 25_000 });
    const data = parseObject(res.stdout);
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
      const data = parseObject(res.stdout);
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

async function stageInterop(ws: WorkspaceStore): Promise<DemoStageResult> {
  return timedStage("interop", "A2A v1.0 Agent Card & MCP 2025-03-26", async () => {
    const cardRes = await ws.run(
      await resolveCliArgv(ws, ["agent-card", "--url", "http://127.0.0.1:8767"]),
      { timeoutMs: 15_000 },
    );
    const mcpRes = await ws.run(await resolveCliArgv(ws, ["mcp-server", "--describe"]), {
      timeoutMs: 15_000,
    });
    const card = parseObject(cardRes.stdout);
    const mcp = parseObject(mcpRes.stdout);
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
    await stageNeeding(ws, ["z3"], () => stageZ3Prove(ws)),
    await stageNeeding(ws, ["z3"], () => stagePatchGuardCve(ws)),
    await stageInterop(ws),
    await stageV8SelectiveVerifier(),
    await stageV8SocraticAndSeal(ws),
    await stageV9ExpGraph(),
    await stageV9AlphaEvolve(),
    await stageNeeding(ws, ["cargo"], () => stageV14CicKernel(ws, resolveCliArgv)),
    await stageNeeding(ws, ["lean"], () => stageV14LeanKernel(ws, resolveCliArgv)),
    await stageNeeding(ws, ["z3"], () => stageV14BitVecLrat(ws, resolveCliArgv)),
    await stageNeeding(ws, ["cargo", "linux"], () => stageV14ElfBinary(ws, resolveCliArgv)),
    await stageNeeding(ws, ["cargo", "z3", "linux"], () => stageV14NativeTcb(ws, resolveCliArgv)),
  ];
  const report = buildDemoReport(stages);
  io.out(opts.json ? `${JSON.stringify(report, null, 2)}\n` : `${renderDemoReport(report)}\n`);
  return report.passed ? 0 : 1;
}

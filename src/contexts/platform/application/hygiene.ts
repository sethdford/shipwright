/** Application use case for `shipwright hygiene`. */
import {
  buildHygieneReport,
  buildPlatformHygieneReport,
  type HygieneScanCounts,
  renderHygieneHelp,
} from "../domain/hygiene";

export interface HygienePort {
  repoRoot(): Promise<string>;
  scanCounts(): Promise<HygieneScanCounts>;
  writeReportFile(relPath: string, content: string): Promise<string>;
  nowIso(): string;
}

export interface HygieneIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

async function handleHygieneReport(
  mode: "report" | "platform-refactor",
  port: HygienePort,
  io: HygieneIO,
): Promise<number> {
  if (mode === "report") {
    io.out("Generating repository hygiene report...");
    const [root, counts] = await Promise.all([port.repoRoot(), port.scanCounts()]);
    const payload = buildHygieneReport(root, counts, port.nowIso());
    const written = await port.writeReportFile(
      ".claude/hygiene-report.json",
      JSON.stringify(payload, null, 2),
    );
    io.out(`Saved hygiene report to ${written}`);
    return 0;
  }
  const counts = await port.scanCounts();
  const payload = buildPlatformHygieneReport(counts, port.nowIso());
  const written = await port.writeReportFile(
    ".claude/platform-hygiene.json",
    JSON.stringify(payload, null, 2),
  );
  io.out(`Scanning for hardcoded fallbacks... (${counts.hardcodedFallbacks} found -> ${written})`);
  return 0;
}

export async function runHygiene(
  args: readonly string[],
  port: HygienePort,
  io: HygieneIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(renderHygieneHelp());
    return 0;
  }
  if (sub === "report" || sub === "platform-refactor") {
    return handleHygieneReport(sub, port, io);
  }
  const counts = await port.scanCounts();
  if (sub === "structure") {
    io.out(`Validating repository structure... (${counts.scripts} scripts, ${counts.tests} tests)`);
    return 0;
  }
  if (sub === "naming") {
    io.out(`Checking naming conventions... (${counts.namingIssues} issue(s))`);
    return 0;
  }
  if (sub === "dead-code") {
    io.out(`Scanning for dead code... (${counts.deadCandidates} candidate(s))`);
    return 0;
  }
  if (sub === "dependencies") {
    io.out(`Auditing dependencies... (${counts.dependencies} declared)`);
    return 0;
  }
  io.err(`Unknown subcommand: ${sub}`);
  return 1;
}

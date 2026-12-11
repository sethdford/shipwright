import type { ContextPorts } from "../context-ports";
import {
  extractCodebasePatterns,
  extractFileHotspots,
  extractGoalKeywords,
  extractMemoryEntries,
  parseContextArgs,
  renderContextBundle,
  renderFilePreviews,
} from "../domain/context";
import { renderContextHelp } from "../domain/context-guidance";

export interface ContextOutputIO {
  out(text: string): void;
  err(text: string): void;
}

const bundlePath = (ports: ContextPorts): string =>
  ports.join(ports.repoDir, ".claude", "pipeline-artifacts", "context-bundle.md");

async function buildRecentPrsSection(ports: ContextPorts): Promise<string> {
  const lines = ["# Recent PR Outcomes", ""];
  if (ports.noGithub) {
    lines.push("(GitHub disabled, using git log)", "", await ports.gitRecentCommits(5));
    return lines.join("\n");
  }
  const prs = await ports.listMergedPrs(5);
  if (prs === null) {
    lines.push("(gh CLI not available, using git log)", "", await ports.gitRecentCommits(5));
    return lines.join("\n");
  }
  if (prs.length === 0) {
    lines.push("(No merged PRs found or GitHub access limited)");
    return lines.join("\n");
  }
  lines.push("## Merged PRs (last 5)", "");
  for (const p of prs) {
    lines.push(`${p.title} (author: ${p.authorLogin}, +${p.additions}−${p.deletions})`);
  }
  return lines.join("\n");
}

function buildArchitectureSection(ports: ContextPorts): string {
  const raw = ports.readText(ports.join(ports.repoDir, ".claude", "ARCHITECTURE.md"));
  if (raw === null) return "# Architecture Decision Records\n\n(No ARCHITECTURE.md found)";
  return ["# Architecture Decision Records", "", ...raw.split(/\r?\n/).slice(0, 40)].join("\n");
}

async function resolveGatherGoal(
  goalInput: string,
  issue: string,
  ports: ContextPorts,
): Promise<string> {
  if (!issue) return goalInput;
  if (ports.noGithub) return `GitHub issue #${issue} (fetch unavailable)`;
  return (await ports.fetchIssueSummary(issue)) ?? `GitHub issue #${issue}`;
}

async function readMemorySection(ports: ContextPorts): Promise<string> {
  const origin = await ports.gitRemoteOrigin();
  const memDir = ports.join(ports.memoryRoot, ports.sha256Prefix12(origin));
  return extractMemoryEntries({
    hasDir: ports.isDir(memDir),
    failuresJson: ports.readText(ports.join(memDir, "failures.json")),
    patternsJson: ports.readText(ports.join(memDir, "patterns.json")),
    decisionsJson: ports.readText(ports.join(memDir, "decisions.json")),
  });
}

async function runGather(
  goalInput: string,
  issue: string,
  stage: string,
  ports: ContextPorts,
  io: ContextOutputIO,
): Promise<number> {
  const goal = await resolveGatherGoal(goalInput, issue, ports);
  io.out(`▸ Building context bundle for ${stage} stage...`);
  const legacyGuide = ports.readText(
    ports.join(ports.repoDir, "docs", "reference", "legacy-guide.md"),
  );
  const bundle = renderContextBundle({
    generatedIso: new Date(ports.now()).toISOString(),
    stage,
    goal,
    boundaryMarker: ports.randomHex(),
    codebasePatterns: extractCodebasePatterns(legacyGuide),
    fileHotspots: extractFileHotspots(ports.readText(ports.intelligenceCachePath)),
    recentPrs: await buildRecentPrsSection(ports),
    memoryEntries: await readMemorySection(ports),
    filePreviews: renderFilePreviews(ports.findMatchingFiles(extractGoalKeywords(goal), 3)),
    architectureDecisions: buildArchitectureSection(ports),
  });
  const target = bundlePath(ports);
  const wrote = ports.writeText(target, bundle);
  if (!wrote.ok) {
    io.err(`✗ Failed to write context bundle: ${wrote.error.message}`);
    return 1;
  }
  io.out(`✓ Context bundle written to ${target}`);
  return 0;
}

function runShow(ports: ContextPorts, io: ContextOutputIO): number {
  const raw = ports.readText(bundlePath(ports));
  if (raw === null) {
    io.out("Pipeline Context — No bundle generated yet");
    io.out("Run 'shipwright context gather --goal \"...\" --stage plan' to create one");
    return 0;
  }
  io.out(raw);
  return 0;
}

function runClear(ports: ContextPorts, io: ContextOutputIO): number {
  const removed = ports.removeFile(bundlePath(ports));
  io.out(removed ? "✓ Context bundle cleared" : "▸ No context bundle to clear — already cleared");
  return 0;
}

export async function runContextCommand(
  args: readonly string[],
  ports: ContextPorts,
  io: ContextOutputIO,
): Promise<number> {
  const parsed = parseContextArgs(args);
  if (!parsed.ok) {
    io.err(`✗ ${parsed.error}`);
    io.out("");
    io.out(renderContextHelp(ports.version));
    return 1;
  }
  if (parsed.subcommand === "help") {
    io.out(renderContextHelp(ports.version));
    return 0;
  }
  if (parsed.subcommand === "show") return runShow(ports, io);
  if (parsed.subcommand === "clear") return runClear(ports, io);
  if (parsed.subcommand === "gather") {
    return runGather(parsed.goal, parsed.issue, parsed.stage, ports, io);
  }
  return 0;
}

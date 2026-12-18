/** Application use case for `shipwright context`. Pure F2 — depends only on ContextEnginePort. */
import type { ContextEnginePort } from "../context-ports";
import {
  type ContextCommand,
  extractGoalKeywords,
  formatCodebasePatterns,
  formatFilePreviewsSection,
  formatMemorySection,
  renderContextBundle,
  renderContextHelp,
} from "../domain/context-engine";

export interface ContextIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

async function handleGather(
  cmd: Extract<ContextCommand, { kind: "gather" }>,
  port: ContextEnginePort,
  io: ContextIO,
): Promise<number> {
  const goal = cmd.issue ? await port.fetchIssueGoal(cmd.issue) : cmd.goal;
  io.out(`▸ Building context bundle for ${cmd.stage} stage...`);
  const keywords = extractGoalKeywords(goal);
  const previews = keywords.length > 0 ? port.findFilePreviews(keywords) : [];
  const markdown = renderContextBundle({
    generatedAtIso: port.nowIso(),
    stage: cmd.stage,
    goal,
    codebasePatterns: formatCodebasePatterns(port.readLegacyGuide()),
    fileHotspots: port.readFileHotspots(),
    recentPrs: await port.readRecentPrs(),
    memorySection: formatMemorySection(await port.readMemorySnapshot()),
    filePreviews:
      keywords.length === 0
        ? "# Relevant File Previews\n\n(Could not identify relevant files from goal)"
        : formatFilePreviewsSection(previews),
    architectureDecisions: port.readArchitectureDecisions(),
  });
  const writtenPath = port.writeBundle(markdown);
  await port.emitEvent("context.gather", { stage: cmd.stage, path: writtenPath });
  io.out(`✓ Context bundle written to ${writtenPath}`);
  return 0;
}

function usageError(message: string, io: ContextIO, version: string): number {
  io.err(message);
  io.out("");
  io.out(renderContextHelp(version));
  return 1;
}

export async function runContextEngine(
  cmd: ContextCommand,
  port: ContextEnginePort,
  io: ContextIO,
  version: string,
): Promise<number> {
  switch (cmd.kind) {
    case "help":
      io.out(renderContextHelp(version));
      return 0;
    case "show": {
      const content = port.readBundle();
      if (content === null) {
        io.out("Pipeline Context — No bundle generated yet");
        io.out("Run 'shipwright context gather --goal \"...\" --stage plan' to create one");
      } else {
        io.out(content);
      }
      return 0;
    }
    case "clear":
      io.out(
        port.clearBundle()
          ? "✓ Context bundle cleared"
          : "▸ No context bundle to clear — already cleared",
      );
      return 0;
    case "gather":
      return handleGather(cmd, port, io);
    case "missing-goal":
      return usageError("✗ Must provide --goal or --issue", io, version);
    case "unknown-option":
      return usageError(`✗ Unknown option: ${cmd.option}`, io, version);
    case "unknown":
      return usageError(`✗ Unknown command: ${cmd.subcommand}`, io, version);
  }
}

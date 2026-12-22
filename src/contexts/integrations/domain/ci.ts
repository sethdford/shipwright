import { byCodeUnit } from "../../../shared/kernel/order";

/** Pure F1 domain logic for `shipwright ci` — workflow generation, analysis, secrets audit, badges, and validation. */

export type CiSubcommand =
  | { readonly kind: "generate"; readonly configPath: string; readonly workflowName: string }
  | { readonly kind: "matrix"; readonly outputPath: string }
  | { readonly kind: "cache"; readonly workflowPath: string }
  | { readonly kind: "analyze"; readonly workflowPath: string }
  | { readonly kind: "secrets"; readonly action: string; readonly repo: string }
  | { readonly kind: "reusable"; readonly templateName: string; readonly outputDir: string }
  | { readonly kind: "badges"; readonly workflowName: string; readonly repo: string }
  | { readonly kind: "validate"; readonly workflowPath: string }
  | { readonly kind: "runners"; readonly action: string }
  | { readonly kind: "help" }
  | { readonly kind: "version" }
  | { readonly kind: "unknown"; readonly name: string };

export function parseCiArgs(args: readonly string[]): CiSubcommand {
  const cmd = args[0] ?? "help";
  if (cmd === "help" || cmd === "--help" || cmd === "-h") return { kind: "help" };
  if (cmd === "version" || cmd === "--version" || cmd === "-v") return { kind: "version" };
  if (cmd === "generate") {
    return {
      kind: "generate",
      configPath: args[1] ?? ".claude/pipeline-artifacts/composed-pipeline.json",
      workflowName: args[2] ?? "shipwright-generated",
    };
  }
  if (cmd === "matrix") {
    return { kind: "matrix", outputPath: args[1] ?? ".github/workflows/test-matrix.yml" };
  }
  if (cmd === "cache") {
    return { kind: "cache", workflowPath: args[1] ?? ".github/workflows/test.yml" };
  }
  if (cmd === "analyze") {
    return { kind: "analyze", workflowPath: args[1] ?? ".github/workflows/test.yml" };
  }
  if (cmd === "secrets") {
    return { kind: "secrets", action: args[1] ?? "audit", repo: args[2] ?? "." };
  }
  if (cmd === "reusable") {
    return {
      kind: "reusable",
      templateName: args[1] ?? "base-test",
      outputDir: args[2] ?? ".github/workflows",
    };
  }
  if (cmd === "badges") {
    return { kind: "badges", workflowName: args[1] ?? "test", repo: args[2] ?? "." };
  }
  if (cmd === "validate") {
    return { kind: "validate", workflowPath: args[1] ?? ".github/workflows/test.yml" };
  }
  if (cmd === "runners") return { kind: "runners", action: args[1] ?? "list" };
  return { kind: "unknown", name: cmd };
}

export interface WorkflowAnalysis {
  readonly fileName: string;
  readonly jobCount: number;
  readonly stepCount: number;
  readonly matrixEnabled: boolean;
  readonly cacheSteps: number;
  readonly hasTimeouts: boolean;
}

function extractEnabledStageIds(pipelineConfigJson: string): string[] {
  try {
    const parsed = JSON.parse(pipelineConfigJson) as {
      stages?: readonly { readonly id?: string; readonly enabled?: boolean }[];
    };
    const ids: string[] = [];
    for (const s of parsed.stages ?? []) {
      if (s.enabled === true && typeof s.id === "string" && s.id.trim().length > 0) {
        ids.push(s.id.trim());
      }
    }
    return ids;
  } catch {
    return [];
  }
}

export function generatePipelineWorkflowYaml(
  pipelineConfigJson: string,
  workflowName: string,
): { readonly yaml: string; readonly stageCount: number } {
  const first = workflowName.charAt(0);
  const title = first ? `${first.toUpperCase()}${workflowName.slice(1)}` : "Shipwright";
  const stages = extractEnabledStageIds(pipelineConfigJson);
  const header = [
    `name: ${title}`,
    "",
    "on:",
    "  push:",
    "    branches: [main]",
    "  pull_request:",
    "    branches: [main]",
    "",
    "env:",
    `  SHIPWRIGHT_PIPELINE: ${workflowName}`,
    "",
    "jobs:",
  ];
  const jobs = stages.flatMap((stageId) => [
    `  ${stageId}:`,
    "    runs-on: ubuntu-latest",
    "    needs: []",
    "    if: success()",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - name: Install dependencies",
    "        run: |",
    "          sudo apt-get update",
    "          sudo apt-get install -y jq tmux",
    `      - name: Run ${stageId} stage`,
    `        run: shipwright pipeline run --stage ${stageId}`,
  ]);
  return { yaml: `${[...header, ...jobs].join("\n")}\n`, stageCount: stages.length };
}

export function injectCacheSteps(workflowYaml: string, cacheStepsYaml: string): string {
  let inserted = false;
  const out: string[] = [];
  for (const line of workflowYaml.split("\n")) {
    out.push(line);
    if (!inserted && /- uses: actions\/checkout@v/.test(line)) {
      out.push(cacheStepsYaml.trimEnd());
      inserted = true;
    }
  }
  return out.join("\n");
}

export function analyzeWorkflowYaml(fileName: string, yaml: string): WorkflowAnalysis {
  const lines = yaml.split("\n");
  let inJobs = false;
  let jobCount = 0;
  for (const l of lines) {
    if (/^jobs:\s*$/.test(l)) inJobs = true;
    else if (/^\S/.test(l)) inJobs = false;
    else if (inJobs && /^ {2}[a-z_-]+:/.test(l)) jobCount++;
  }
  const stepCount = lines.filter((l) => l.includes("      - name:")).length;
  const matrixEnabled = lines.some((l) => l.includes("matrix:"));
  const cacheSteps = lines.filter((l) => l.includes("actions/cache")).length;
  const hasTimeouts = lines.some((l) => l.includes("timeout-minutes:"));
  return { fileName, jobCount, stepCount, matrixEnabled, cacheSteps, hasTimeouts };
}

export function renderWorkflowAnalysis(a: WorkflowAnalysis): string {
  const lines = [
    "",
    `Workflow Analysis: ${a.fileName}`,
    `  Jobs: ${a.jobCount}`,
    `  Steps: ${a.stepCount}`,
    `  Matrix enabled: ${a.matrixEnabled ? "yes" : "no"}`,
    `  Cache steps: ${a.cacheSteps}`,
    `  Timeouts configured: ${a.hasTimeouts ? "yes" : "no"}`,
    "",
  ];
  if (a.cacheSteps === 0) {
    lines.push("⚠ No caching detected. Run 'shipwright ci cache' to optimize");
  }
  if (!a.hasTimeouts) {
    lines.push("⚠ No job timeouts configured. Consider adding timeout-minutes");
  }
  lines.push("✓ Analysis complete");
  return lines.join("\n");
}

export function validateWorkflowYaml(yaml: string): {
  readonly ok: boolean;
  readonly message: string;
} {
  const lines = yaml.split("\n");
  const hasName = lines.some((l) => /^name:/.test(l));
  const hasOn = lines.some((l) => /^on:/.test(l));
  const hasJobs = lines.some((l) => /^jobs:/.test(l));
  if (!hasName || !hasOn || !hasJobs) {
    return { ok: false, message: "Workflow missing required sections (name, on, jobs)" };
  }
  return { ok: true, message: "Workflow YAML is valid" };
}

export function scanWorkflowSecrets(files: readonly string[]): readonly string[] {
  const found = new Set<string>();
  const re = /\$\{\{\s*secrets\.([A-Z_][A-Z0-9_]*)/g;
  for (const content of files) {
    for (const m of content.matchAll(re)) {
      if (m[1]) found.add(m[1]);
    }
  }
  return [...found].sort(byCodeUnit);
}

export function parseRemoteOwnerRepo(
  remoteUrl: string,
): { readonly owner: string; readonly repo: string } | null {
  const trimmed = remoteUrl.trim();
  const match = /[:/]([^/:]+)\/([^/.]+?)(?:\.git)?$/.exec(trimmed);
  if (!match?.[1] || !match[2]) return null;
  return { owner: match[1], repo: match[2] };
}

export function renderBadgeMarkdown(workflowName: string, owner: string, repo: string): string {
  const url = `https://github.com/${owner}/${repo}/actions/workflows/${workflowName}.yml`;
  return [
    "",
    "Status Badge Markdown:",
    "",
    `[![${workflowName}](${url}/badge.svg)](${url})`,
    "",
    `✓ Badges generated for ${owner}/${repo}`,
  ].join("\n");
}

export function renderRunnersOutput(action: "list" | "recommend"): string {
  if (action === "list") {
    return [
      "▸ GitHub-hosted runners available:",
      "",
      "  ubuntu-latest      - Linux (Ubuntu 22.04)",
      "  macos-latest       - macOS (ARM64)",
      "  windows-latest     - Windows Server 2022",
      "  ubuntu-20.04       - Linux (Ubuntu 20.04)",
      "  macos-12           - macOS (Intel)",
      "",
    ].join("\n");
  }
  return [
    "▸ Runner recommendations based on workload",
    "",
    "  Build/test (fast):   ubuntu-latest",
    "  Multi-OS testing:   matrix [ubuntu, macos, windows]",
    "  Bash scripting:     ubuntu-latest or macos-latest",
    "  Production deploy:  self-hosted runner",
    "",
  ].join("\n");
}

export function renderCiHelp(): string {
  return [
    "shipwright ci — GitHub Actions CI/CD Orchestration",
    "",
    "USAGE",
    "  shipwright ci <command> [options]",
    "",
    "COMMANDS",
    "  generate [config] [name]     Generate workflow YAML from pipeline config",
    "  analyze [workflow]           Analyze workflow efficiency and recommendations",
    "  matrix [output]              Generate test matrix configuration",
    "  cache [workflow]             Optimize caching strategy in workflow",
    "  secrets <audit|check|rotate> Manage and audit required secrets",
    "  reusable [template] [dir]    Generate reusable workflow templates",
    "  badges [workflow] [repo]     Generate status badge markdown",
    "  runners <list|recommend>     Runner management and recommendations",
    "  validate [workflow]          Validate workflow YAML syntax",
    "  help                         Show this help message",
    "  version                      Show version",
  ].join("\n");
}

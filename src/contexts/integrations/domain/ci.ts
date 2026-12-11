import { parse as parseYaml } from "yaml";

export type CiSubcommand =
  | "generate"
  | "analyze"
  | "matrix"
  | "cache"
  | "secrets"
  | "reusable"
  | "badges"
  | "runners"
  | "validate"
  | "help"
  | "version"
  | "unknown";

export interface CiCliOptions {
  readonly subcommand: CiSubcommand;
  readonly rawSubcommand: string;
  readonly rest: readonly string[];
}

export interface WorkflowAnalysis {
  readonly fileName: string;
  readonly jobCount: number;
  readonly stepCount: number;
  readonly matrixEnabled: boolean;
  readonly cacheSteps: number;
  readonly hasTimeout: boolean;
}

const KNOWN = new Set([
  "generate",
  "analyze",
  "matrix",
  "cache",
  "secrets",
  "reusable",
  "badges",
  "runners",
  "validate",
  "help",
  "version",
]);

export function parseCiArgs(args: readonly string[]): CiCliOptions {
  const raw = args[0] ?? "help";
  if (raw === "--help" || raw === "-h") {
    return { subcommand: "help", rawSubcommand: raw, rest: args.slice(1) };
  }
  if (raw === "--version" || raw === "-v") {
    return { subcommand: "version", rawSubcommand: raw, rest: args.slice(1) };
  }
  const subcommand: CiSubcommand = KNOWN.has(raw) ? (raw as CiSubcommand) : "unknown";
  return { subcommand, rawSubcommand: raw, rest: args.slice(1) };
}

export function parseEnabledPipelineStages(rawJson: string): string[] {
  try {
    const parsed = JSON.parse(rawJson) as { stages?: Array<{ id?: unknown; enabled?: unknown }> };
    if (!Array.isArray(parsed.stages)) return [];
    return parsed.stages
      .filter((s) => s.enabled === true && typeof s.id === "string" && s.id.length > 0)
      .map((s) => s.id as string);
  } catch {
    return [];
  }
}

export function generateWorkflowYaml(workflowName: string, stageIds: readonly string[]): string {
  const displayName =
    workflowName.length > 0
      ? `${workflowName[0]?.toUpperCase() ?? ""}${workflowName.slice(1)}`
      : "Shipwright-generated";
  const lines = [
    `name: ${displayName}`,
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
  for (const stageId of stageIds) {
    lines.push(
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
    );
  }
  return `${lines.join("\n")}\n`;
}

export function insertCacheSteps(workflowYaml: string, cacheSteps: string): string {
  const out: string[] = [];
  let inserted = false;
  for (const line of workflowYaml.split(/\r?\n/)) {
    out.push(line);
    if (!inserted && /- uses: actions\/checkout@v/.test(line)) {
      out.push(cacheSteps.replace(/\n$/, ""));
      inserted = true;
    }
  }
  return `${out.join("\n")}\n`;
}

export function analyzeWorkflowYaml(fileName: string, content: string): WorkflowAnalysis {
  const lines = content.split(/\r?\n/);
  const jobCount = lines.filter((l) => /^ {2}[a-z_-]*:/.test(l)).length;
  const stepCount = lines.filter((l) => l.includes("      - name:")).length;
  const matrixEnabled = lines.some((l) => l.includes("matrix:"));
  const cacheSteps = lines.filter((l) => l.includes("actions/cache")).length;
  const hasTimeout = lines.some((l) => l.includes("timeout-minutes:"));
  return { fileName, jobCount, stepCount, matrixEnabled, cacheSteps, hasTimeout };
}

export function renderWorkflowAnalysis(a: WorkflowAnalysis): string {
  const lines = [
    "",
    `Workflow Analysis: ${a.fileName}`,
    `  Jobs: ${a.jobCount}`,
    `  Steps: ${a.stepCount}`,
    `  Matrix enabled: ${a.matrixEnabled ? "yes" : "no"}`,
    `  Cache steps: ${a.cacheSteps}`,
    `  Timeouts configured: ${a.hasTimeout ? "yes" : "no"}`,
    "",
  ];
  if (a.cacheSteps === 0) {
    lines.push("⚠ No caching detected. Run 'shipwright ci cache' to optimize");
  }
  if (!a.hasTimeout) {
    lines.push("⚠ No job timeouts configured. Consider adding timeout-minutes");
  }
  lines.push("✓ Analysis complete");
  return lines.join("\n");
}

export function extractReferencedSecrets(workflowContents: readonly string[]): string[] {
  const found = new Set<string>();
  const re = /\$\{\{\s*secrets\.([A-Z0-9_]+)/g;
  for (const content of workflowContents) {
    for (const m of content.matchAll(re)) {
      if (m[1]) found.add(m[1]);
    }
  }
  return [...found].sort();
}

export function parseGitRemoteOwnerRepo(
  url: string,
): { readonly owner: string; readonly repo: string } | null {
  const match = url.trim().match(/[:/]([^/:]+)\/([^/]+?)(?:\.git)?$/);
  if (!match?.[1] || !match?.[2]) return null;
  return { owner: match[1], repo: match[2] };
}

export function renderBadgeMarkdown(workflowName: string, owner: string, repo: string): string {
  const base = `https://github.com/${owner}/${repo}/actions/workflows/${workflowName}.yml`;
  return `[![${workflowName}](${base}/badge.svg)](${base})`;
}

export function validateWorkflowYaml(
  content: string,
):
  | { readonly valid: true; readonly detail: string }
  | { readonly valid: false; readonly reason: string } {
  try {
    const doc = parseYaml(content) as unknown;
    if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
      return { valid: false, reason: "Workflow missing required sections (name, on, jobs)" };
    }
    const obj = doc as Record<string, unknown>;
    if (!("name" in obj && "on" in obj && "jobs" in obj)) {
      return { valid: false, reason: "Workflow missing required sections (name, on, jobs)" };
    }
    return { valid: true, detail: "Workflow YAML is valid" };
  } catch {
    return { valid: false, reason: "Workflow YAML syntax is invalid" };
  }
}

export function renderRunnersList(): string {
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

export function renderRunnersRecommend(): string {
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
    "",
  ].join("\n");
}

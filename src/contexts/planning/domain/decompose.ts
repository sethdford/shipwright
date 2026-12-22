/** Pure F1 issue complexity analysis & DAG scheduling domain for `shipwright decompose`. */
import { lookUp } from "../../../shared/kernel/flags";
import { err, ok, type Result } from "../../../shared/kernel/result";

export interface DecomposeSubtask {
  readonly title: string;
  readonly description: string;
  readonly acceptance_criteria?: readonly string[];
  readonly test_approach?: string;
  readonly depends_on: readonly number[];
  readonly estimated_hours: number;
}

export interface DecomposeAnalysis {
  readonly issue_number: number;
  readonly complexity_score: number;
  readonly estimated_hours: number;
  readonly should_decompose: boolean;
  readonly reasoning: string;
  readonly subtasks: readonly DecomposeSubtask[];
}

export interface ExecutionWave {
  readonly wave: number;
  readonly tasks: readonly number[];
}

export interface TopoSortResult {
  readonly waves: readonly ExecutionWave[];
  readonly total_tasks: number;
  readonly max_wave: number;
}

export interface CriticalPathResult {
  readonly critical_path_hours: number;
  readonly total_tasks: number;
  readonly bottleneck_tasks: readonly {
    readonly index: number;
    readonly title: string;
    readonly hours: number;
  }[];
}

export type DecomposeCommandRequest =
  | { readonly kind: "help" }
  | { readonly kind: "version" }
  | { readonly kind: "analyze"; readonly issue: string }
  | { readonly kind: "decompose"; readonly issue: string }
  | { readonly kind: "auto"; readonly issue: string }
  | { readonly kind: "schedule"; readonly file: string; readonly issue?: string }
  | { readonly kind: "critical-path"; readonly file: string }
  | { readonly kind: "visualize"; readonly file: string; readonly format: "text" | "mermaid" };

export function mockDecomposeAnalysis(issueNum: number): DecomposeAnalysis {
  return {
    issue_number: issueNum,
    complexity_score: 85,
    estimated_hours: 12,
    should_decompose: true,
    reasoning: "Issue involves major architectural changes",
    subtasks: [
      {
        title: "Subtask 1: Design phase",
        description: "Plan and document the new architecture",
        acceptance_criteria: ["Design approved", "Architecture documented"],
        test_approach: "Code review",
        depends_on: [],
        estimated_hours: 3,
      },
      {
        title: "Subtask 2: Implementation phase",
        description: "Implement core changes",
        acceptance_criteria: ["Core features working", "Tests pass"],
        test_approach: "Unit tests",
        depends_on: [0],
        estimated_hours: 6,
      },
      {
        title: "Subtask 3: Integration & testing",
        description: "Integrate changes and add tests",
        acceptance_criteria: ["Integration complete", "E2E tests pass"],
        test_approach: "Integration tests",
        depends_on: [1],
        estimated_hours: 3,
      },
    ],
  };
}

export function parseDecomposeAnalysis(raw: string): Result<DecomposeAnalysis, string> {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || !Array.isArray(obj.subtasks)) return err("Analysis JSON missing subtasks array");
    const subtasks: DecomposeSubtask[] = obj.subtasks.map((s) => {
      const r = (s ?? {}) as Record<string, unknown>;
      return {
        title: typeof r.title === "string" ? r.title : "Untitled subtask",
        description: typeof r.description === "string" ? r.description : "",
        ...(Array.isArray(r.acceptance_criteria)
          ? { acceptance_criteria: r.acceptance_criteria.map(String) }
          : {}),
        ...(typeof r.test_approach === "string" ? { test_approach: r.test_approach } : {}),
        depends_on: Array.isArray(r.depends_on)
          ? r.depends_on.map((n) => Number(n)).filter((n) => Number.isInteger(n))
          : [],
        estimated_hours:
          typeof r.estimated_hours === "number" && Number.isFinite(r.estimated_hours)
            ? r.estimated_hours
            : 1,
      };
    });
    return ok({
      issue_number: Number(obj.issue_number ?? 0),
      complexity_score: Number(obj.complexity_score ?? 0),
      estimated_hours: Number(obj.estimated_hours ?? 0),
      should_decompose: Boolean(obj.should_decompose),
      reasoning: typeof obj.reasoning === "string" ? obj.reasoning : "",
      subtasks,
    });
  } catch {
    return err("Failed to parse analysis JSON");
  }
}

export function validateDecomposeDag(
  analysis: DecomposeAnalysis,
): { readonly valid: true } | { readonly valid: false; readonly error: string } {
  const n = analysis.subtasks.length;
  for (let i = 0; i < n; i++) {
    for (const dep of analysis.subtasks[i]?.depends_on ?? []) {
      if (dep < 0 || dep >= n) return { valid: false, error: `Invalid dependency index ${dep}` };
      if (dep === i) return { valid: false, error: `Self-dependency at task ${i}` };
    }
  }
  const state = new Uint8Array(n); // 0=unvisited, 1=visiting, 2=done
  const dfs = (u: number): boolean => {
    state[u] = 1;
    for (const dep of analysis.subtasks[u]?.depends_on ?? []) {
      if (state[dep] === 1) return false;
      if (state[dep] === 0 && !dfs(dep)) return false;
    }
    state[u] = 2;
    return true;
  };
  for (let i = 0; i < n; i++) {
    if (state[i] === 0 && !dfs(i)) return { valid: false, error: "Circular dependency detected" };
  }
  return { valid: true };
}

export function topoSortSubtasks(analysis: DecomposeAnalysis): Result<TopoSortResult, string> {
  const check = validateDecomposeDag(analysis);
  if (!check.valid) return err(check.error);
  const n = analysis.subtasks.length;
  const memo = new Map<number, number>();
  const depthOf = (i: number): number => {
    const hit = memo.get(i);
    if (hit !== undefined) return hit;
    const deps = analysis.subtasks[i]?.depends_on ?? [];
    const d = deps.length === 0 ? 0 : 1 + Math.max(...deps.map(depthOf));
    memo.set(i, d);
    return d;
  };
  const byWave = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const w = depthOf(i) + 1;
    const list = byWave.get(w) ?? [];
    list.push(i);
    byWave.set(w, list);
  }
  const waves = [...byWave.entries()]
    .sort(([a], [b]) => a - b)
    .map(([wave, tasks]) => ({ wave, tasks }));
  return ok({ waves, total_tasks: n, max_wave: waves.at(-1)?.wave ?? 0 });
}

export function analyzeCriticalPath(analysis: DecomposeAnalysis): CriticalPathResult {
  const totalHours = analysis.subtasks.reduce((sum, s) => sum + (s.estimated_hours || 1), 0);
  const bottlenecks = analysis.subtasks
    .map((s, index) => ({ index, title: s.title, hours: s.estimated_hours || 1 }))
    .filter((b) => b.hours >= 4);
  return {
    critical_path_hours: totalHours,
    total_tasks: analysis.subtasks.length,
    bottleneck_tasks: bottlenecks,
  };
}

export function visualizeDecomposeDag(
  analysis: DecomposeAnalysis,
  format: "text" | "mermaid",
): string {
  if (format === "mermaid") {
    const lines = ["graph TD"];
    analysis.subtasks.forEach((t, i) => {
      lines.push(`  task${i}["[${i}] ${t.title}"]`);
      for (const d of t.depends_on) lines.push(`  task${d} --> task${i}`);
    });
    return `${lines.join("\n")}\n`;
  }
  const lines = [
    `Dependencies DAG - Issue ${analysis.issue_number}`,
    "==================================================",
  ];
  analysis.subtasks.forEach((t, i) => {
    lines.push(`[${i}] ${t.title}`);
    const dependencies = t.depends_on.map((d) => `[${d}]`).join(", ");
    lines.push(
      t.depends_on.length > 0 ? `    depends on: ${dependencies}` : "    (no dependencies)",
    );
  });
  return `${lines.join("\n")}\n`;
}

type ParseDecompose = (arg: string, more?: string) => DecomposeCommandRequest | string;

/** What a subcommand needs after its first word, and what it then asks for. */
const DECOMPOSE: Readonly<Record<string, readonly [string, ParseDecompose]>> = {
  analyze: ["<issue-number>", (issue) => ({ kind: "analyze", issue })],
  decompose: ["<issue-number>", (issue) => ({ kind: "decompose", issue })],
  auto: ["<issue-number>", (issue) => ({ kind: "auto", issue })],
  schedule: [
    "<analysis-json-file> [issue-number]",
    (file, issue) => ({ kind: "schedule", file, ...(issue ? { issue } : {}) }),
  ],
  "critical-path": ["<analysis-json-file>", (file) => ({ kind: "critical-path", file })],
  visualize: [
    "<analysis-json-file> [text|mermaid]",
    (file, format = "text") =>
      format === "text" || format === "mermaid"
        ? { kind: "visualize", file, format }
        : `Unknown format: ${format} (use 'text' or 'mermaid')`,
  ],
};

export function parseDecomposeArgs(
  argv: readonly string[],
): Result<DecomposeCommandRequest, string> {
  const [cmd = "help", arg, more] = argv;
  if (cmd === "help" || cmd === "--help" || cmd === "-h") return ok({ kind: "help" });
  if (cmd === "--version" || cmd === "-v") return ok({ kind: "version" });
  const known = lookUp(DECOMPOSE, cmd);
  if (!known) return err(`Unknown command: ${cmd}`);
  const [needs, parse] = known;
  if (!arg) return err(`Usage: shipwright decompose ${cmd} ${needs}`);
  const request = parse(arg, more);
  return typeof request === "string" ? err(request) : ok(request);
}

export function renderDecomposeHelp(): string {
  return `shipwright decompose — Issue Complexity & DAG Scheduling

USAGE
  sw decompose <command> [options]

COMMANDS
  analyze <num>              Analyze complexity without creating issues
  decompose <num>            Analyze + create subtask issues if needed
  auto <num>                 Daemon mode: silent decomposition
  schedule <file> [issue]    Create execution schedule from analysis JSON
  critical-path <file>       Analyze critical path (bottlenecks)
  visualize <file> [fmt]     Render DAG (text or mermaid format)
`;
}

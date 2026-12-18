/** Application use case for `shipwright testgen`. */
import {
  analyzeFileCoverage,
  renderCoverageHuman,
  renderTestgenHelp,
  scoreTestQuality,
} from "../domain/testgen";

export interface TestgenPort {
  readText(path: string): Promise<string | null>;
  readSiblingTest(targetPath: string): Promise<string>;
  getThreshold(): Promise<number>;
  setThreshold(pct: number): Promise<void>;
}

export interface TestgenIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

async function handleThreshold(
  args: readonly string[],
  port: TestgenPort,
  io: TestgenIO,
): Promise<number> {
  const action = args[0] ?? "show";
  if (action === "show") {
    io.out(`Current coverage threshold: ${await port.getThreshold()}%`);
    return 0;
  }
  if (action === "set") {
    const n = Number.parseInt(args[1] ?? "", 10);
    if (!Number.isFinite(n) || n < 0 || n > 100) {
      io.err("Error: threshold must be an integer between 0 and 100");
      return 1;
    }
    await port.setThreshold(n);
    io.out(`Coverage threshold set to ${n}%`);
    return 0;
  }
  io.err(`Unknown threshold action: ${action}`);
  return 1;
}

async function handleCoverageOrGaps(
  mode: "coverage" | "gaps",
  args: readonly string[],
  port: TestgenPort,
  io: TestgenIO,
): Promise<number> {
  const target = args[0];
  if (!target) {
    io.err(`Error: target file required for ${mode}`);
    return 1;
  }
  const source = await port.readText(target);
  if (source === null) {
    io.err(`Error: file not found: ${target}`);
    return 1;
  }
  const report = analyzeFileCoverage(target, source, await port.readSiblingTest(target));
  if (mode === "gaps") {
    io.out(
      `Finding test gaps in ${target}...\n` +
        (report.untestedFunctions.length > 0
          ? report.untestedFunctions.map((f) => `  - ${f}`).join("\n")
          : "  No untested functions found."),
    );
    return 0;
  }
  io.out(args[1] === "json" ? JSON.stringify(report, null, 2) : renderCoverageHuman(report));
  return 0;
}

export async function runTestgen(
  args: readonly string[],
  port: TestgenPort,
  version: string,
  io: TestgenIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(renderTestgenHelp());
    return 0;
  }
  if (sub === "--version" || sub === "-v" || sub === "version") {
    io.out(`shipwright testgen v${version}`);
    return 0;
  }
  if (sub === "coverage") return handleCoverageOrGaps("coverage", args.slice(1), port, io);
  if (sub === "gaps") return handleCoverageOrGaps("gaps", args.slice(1), port, io);
  if (sub === "threshold") return handleThreshold(args.slice(1), port, io);
  if (sub === "quality") {
    const file = args[1];
    if (!file) {
      io.err("Error: test file path required");
      return 1;
    }
    const content = await port.readText(file);
    if (content === null) {
      io.err(`Error: test file not found: ${file}`);
      return 1;
    }
    const q = scoreTestQuality(file, content);
    io.out(
      `Scoring test quality for ${file}: ${q.score}/100 (grade ${q.grade}, ${q.assertions} assertions)`,
    );
    return 0;
  }
  io.err(`Unknown command: ${sub}`);
  return 1;
}

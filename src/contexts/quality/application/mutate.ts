/** Application use case for `shipwright mutate` (F2: ports only). */

import {
  applyMutantToContent,
  generateMutantsForFile,
  type MutantOutcome,
  type MutantSpec,
  type MutateArgs,
  parseChangedLinesByFile,
  parseMutationArgs,
  renderMutationHelp,
  renderMutationReport,
  summarizeMutationRun,
} from "../domain/mutation";
import type { MutationIO, MutationPort, MutationTestResult } from "../mutation-ports";

function collectExplicitFiles(
  files: readonly string[],
  maxMutants: number,
  port: MutationPort,
  io: MutationIO,
): readonly MutantSpec[] | null {
  const mutants: MutantSpec[] = [];
  for (const file of files) {
    if (mutants.length >= maxMutants) break;
    const body = port.readTextFile(file);
    if (body === null) {
      io.err(`✗ File not found: ${file}`);
      return null;
    }
    const rem = maxMutants - mutants.length;
    mutants.push(...generateMutantsForFile(file, body, null, rem, mutants.length + 1));
  }
  return mutants;
}

async function collectMutants(
  parsed: MutateArgs,
  port: MutationPort,
  io: MutationIO,
): Promise<readonly MutantSpec[] | null> {
  if (parsed.files.length > 0) {
    return collectExplicitFiles(parsed.files, parsed.maxMutants, port, io);
  }
  const diff = await port.gitDiff(parsed.baseRef);
  if (diff === null) {
    io.err(`✗ Could not read git diff against ${parsed.baseRef}`);
    return null;
  }
  const mutants: MutantSpec[] = [];
  for (const [file, lines] of parseChangedLinesByFile(diff)) {
    if (mutants.length >= parsed.maxMutants) break;
    const body = port.readTextFile(file);
    if (body === null) continue;
    const rem = parsed.maxMutants - mutants.length;
    mutants.push(...generateMutantsForFile(file, body, lines, rem, mutants.length + 1));
  }
  return mutants;
}

function statusFor(res: MutationTestResult) {
  if (res.timedOut) return "timeout";
  if (res.passed) return "survived";
  return "killed";
}

async function evaluateOneMutant(
  mutant: MutantSpec,
  testCmd: readonly string[],
  timeoutMs: number,
  port: MutationPort,
): Promise<MutantOutcome> {
  const original = port.readTextFile(mutant.file);
  if (original === null) return { mutant, status: "survived", durationMs: 0 };
  try {
    port.writeTextFile(mutant.file, applyMutantToContent(original, mutant));
    const res = await port.runTest(testCmd, timeoutMs);
    const status = statusFor(res);
    return { mutant, status, durationMs: res.durationMs };
  } finally {
    port.writeTextFile(mutant.file, original);
  }
}

function renderDryRun(mutants: readonly MutantSpec[], json: boolean): string {
  if (json) return JSON.stringify({ dryRun: true, count: mutants.length, mutants }, null, 2);
  const rows = mutants.map((m) => `  [${m.id}] ${m.file}:${m.line} (${m.description})`);
  return `Planned ${mutants.length} mutant(s):\n${rows.join("\n")}`;
}

export async function runMutate(
  args: readonly string[],
  port: MutationPort,
  io: MutationIO,
): Promise<number> {
  const read = parseMutationArgs(args);
  if (!read.ok) {
    io.err(`✗ ${read.error}`);
    return 1;
  }
  const parsed = read.value;
  if (parsed.help) {
    io.out(renderMutationHelp());
    return 0;
  }
  const mutants = await collectMutants(parsed, port, io);
  if (mutants === null) return 1;
  if (parsed.dryRun) {
    io.out(renderDryRun(mutants, parsed.json));
    return 0;
  }
  if (mutants.length > 0 && !(await port.runTest(parsed.testCmd, parsed.timeoutMs)).passed) {
    io.err("✗ Baseline test suite failed — refusing mutation run (fix tests first)");
    return 1;
  }
  const outcomes: MutantOutcome[] = [];
  for (const m of mutants) {
    outcomes.push(await evaluateOneMutant(m, parsed.testCmd, parsed.timeoutMs, port));
  }
  const report = summarizeMutationRun(outcomes, {
    generatedAt: port.nowIso(),
    baseRef: parsed.baseRef,
    testCommand: parsed.testCmd,
    minScorePct: parsed.minScorePct,
  });
  await port.recordReport(report);
  io.out(parsed.json ? JSON.stringify(report, null, 2) : renderMutationReport(report));
  return report.verdict === "fail" ? 1 : 0;
}

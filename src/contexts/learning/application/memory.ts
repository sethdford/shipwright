/** Pure F2 application use case for `shipwright memory`. */
import { classifyFailure } from "../domain/failure";
import { evaluateLessonTrial, renderLessonTrial } from "../domain/lesson-trial";
import {
  decayMemoryEntries,
  type GlobalMemorySnapshot,
  promoteGlobalPatterns,
  type RepoMemorySnapshot,
  recordFixOutcome,
  upsertFailureEntry,
} from "../domain/memory";
import { extractArtifactsLearnings, searchWeightedMemory } from "../domain/memory-analysis";
import {
  type MemoryCommandRequest,
  parseMemoryArgs,
  renderGlobalMemoryShow,
  renderMemoryHelp,
  renderMemoryInject,
  renderMemoryShow,
  renderMemoryStats,
} from "../domain/memory-render";
import type { FactoryLesson } from "../domain/postmortem-memory";
import { foldLessons, renderLessonList } from "../domain/run-lessons";
import type { MemoryCliPort } from "../ports";

export interface MemoryRunOutcome {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

function isoAndEpoch(now: Date): { iso: string; epoch: number } {
  return {
    iso: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
    epoch: Math.floor(now.getTime() / 1000),
  };
}

async function handleExportOrSearch(
  req: Extract<MemoryCommandRequest, { kind: "export" | "search" | "search-weighted" }>,
  snap: RepoMemorySnapshot,
  globalMem: GlobalMemorySnapshot,
  lessons: readonly FactoryLesson[],
  iso: string,
  epoch: number,
): Promise<MemoryRunOutcome> {
  if (req.kind === "export") {
    const payload = {
      exported_at: iso,
      repo: snap.repo_name,
      repo_hash: snap.repo_hash,
      patterns: snap.patterns,
      failures: { failures: snap.failures },
      decisions: { decisions: snap.decisions },
      metrics: { baselines: snap.metrics },
      lessons,
      global: globalMem,
    };
    return { exitCode: 0, stdout: `${JSON.stringify(payload, null, 2)}\n`, stderr: "" };
  }
  if (req.kind === "search-weighted") {
    const hits = searchWeightedMemory(snap, req.query, epoch, req.maxResults);
    return { exitCode: 0, stdout: `${JSON.stringify(hits, null, 2)}\n`, stderr: "" };
  }
  const hits = searchWeightedMemory(snap, req.query, epoch, 20);
  if (hits.length === 0)
    return { exitCode: 0, stdout: `No memories matching "${req.query}"\n`, stderr: "" };
  const found = hits.map((h) => `  [${h.source}] ${h.text}`).join("\n");
  return {
    exitCode: 0,
    stdout: `${found}\n`,
    stderr: "",
  };
}

type ReadOnlyReq = Extract<
  MemoryCommandRequest,
  {
    kind:
      | "show"
      | "search"
      | "export"
      | "stats"
      | "inject"
      | "get"
      | "search-weighted"
      | "ab-report";
  }
>;

async function handleReadOnly(req: ReadOnlyReq, port: MemoryCliPort): Promise<MemoryRunOutcome> {
  const id = await port.repoIdentity();
  const [snap, globalMem, lessons] = await Promise.all([
    port.loadRepoMemory(id),
    port.loadGlobalMemory(),
    port.listFactoryLessons(),
  ]);
  const { iso, epoch } = isoAndEpoch(port.now());
  if (req.kind === "show") {
    if (req.global) return { exitCode: 0, stdout: renderGlobalMemoryShow(globalMem), stderr: "" };
    const learned = renderLessonList(foldLessons(await port.runLessonRecords()));
    return { exitCode: 0, stdout: renderMemoryShow(snap, lessons) + learned, stderr: "" };
  }
  if (req.kind === "inject") {
    return { exitCode: 0, stdout: renderMemoryInject(req.stage, snap, lessons), stderr: "" };
  }
  if (req.kind === "stats") {
    return { exitCode: 0, stdout: `${renderMemoryStats(snap, globalMem, lessons)}\n`, stderr: "" };
  }
  if (req.kind === "get") {
    return { exitCode: 0, stdout: `${snap.metrics[req.name] ?? ""}\n`, stderr: "" };
  }
  if (req.kind === "ab-report") {
    const trial = evaluateLessonTrial(await port.runLessonRecords());
    return { exitCode: 0, stdout: renderLessonTrial(trial), stderr: "" };
  }
  return handleExportOrSearch(req, snap, globalMem, lessons, iso, epoch);
}

function unwrapList<T>(raw: unknown, key: string, fallback: readonly T[]): readonly T[] {
  if (Array.isArray(raw)) return raw as readonly T[];
  if (raw && typeof raw === "object") {
    const inner = (raw as Record<string, unknown>)[key];
    if (Array.isArray(inner)) return inner as readonly T[];
  }
  return fallback;
}

async function handleImport(
  file: string,
  snap: RepoMemorySnapshot,
  iso: string,
  port: MemoryCliPort,
): Promise<MemoryRunOutcome> {
  const raw = await port.readTextFile(file);
  if (!raw.ok) return { exitCode: 1, stdout: "", stderr: `✗ File not found: ${file}\n` };
  try {
    const parsed = JSON.parse(raw.value) as Record<string, unknown>;
    const rawM = parsed.metrics as
      | ({ baselines?: Record<string, string> } & Record<string, string>)
      | undefined;
    const baselines = rawM?.baselines ?? rawM;
    await port.saveRepoMemory({
      ...snap,
      updated_at: iso,
      patterns: (parsed.patterns as RepoMemorySnapshot["patterns"]) ?? snap.patterns,
      failures: unwrapList(parsed.failures, "failures", snap.failures),
      decisions: unwrapList(parsed.decisions, "decisions", snap.decisions),
      metrics: baselines ? { ...snap.metrics, ...baselines } : snap.metrics,
    });
    return { exitCode: 0, stdout: `✓ Imported memory from ${file}\n`, stderr: "" };
  } catch {
    return { exitCode: 1, stdout: "", stderr: `✗ Invalid JSON in ${file}\n` };
  }
}

async function handleCapture(
  stateFile: string,
  artifactsDir: string,
  snap: RepoMemorySnapshot,
  iso: string,
  epoch: number,
  port: MemoryCliPort,
): Promise<MemoryRunOutcome> {
  const inputs = await port.readCaptureInputs(stateFile, artifactsDir);
  const learned = extractArtifactsLearnings(inputs);
  let failures = [...snap.failures];
  for (const f of learned.failures) failures = upsertFailureEntry(failures, f, iso, epoch);
  await port.saveRepoMemory({
    ...snap,
    updated_at: iso,
    failures,
    review_findings:
      learned.reviewFindings.length > 0 ? learned.reviewFindings : snap.review_findings,
    test_summary: learned.testSummary || snap.test_summary,
  });
  const nextGlobal = promoteGlobalPatterns(failures, await port.loadGlobalMemory());
  await port.saveGlobalMemory(nextGlobal);
  return {
    exitCode: 0,
    stdout: `✓ Captured pipeline learnings (${failures.length} patterns)\n`,
    stderr: "",
  };
}

async function handleCaptureAndPattern(
  req: Extract<
    MemoryCommandRequest,
    { kind: "capture" | "pattern" | "import" | "analyze-failure" }
  >,
  port: MemoryCliPort,
): Promise<MemoryRunOutcome> {
  if (req.kind === "analyze-failure") {
    const raw = await port.readTextFile(req.logFile);
    const cls = classifyFailure({ text: raw.ok ? raw.value : req.logFile });
    return {
      exitCode: 0,
      stdout: `${JSON.stringify({ stage: req.stage, class: cls }, null, 2)}\n`,
      stderr: "",
    };
  }
  const id = await port.repoIdentity();
  const snap = await port.loadRepoMemory(id);
  const { iso, epoch } = isoAndEpoch(port.now());
  if (req.kind === "import") return handleImport(req.file, snap, iso, port);
  if (req.kind === "pattern") {
    const detected = await port.detectProjectPatterns();
    await port.saveRepoMemory({ ...snap, updated_at: iso, patterns: detected });
    const p = detected.project;
    return {
      exitCode: 0,
      stdout: `✓ Detected project patterns: type=${p.type} framework=${p.framework} test_runner=${p.test_runner} imports=${detected.conventions.import_style}\n`,
      stderr: "",
    };
  }
  return handleCapture(req.stateFile, req.artifactsDir, snap, iso, epoch, port);
}

type MutationReq = Extract<
  MemoryCommandRequest,
  { kind: "forget" | "metric" | "decision" | "fix-outcome" | "decay" }
>;

async function handleMutations(req: MutationReq, port: MemoryCliPort): Promise<MemoryRunOutcome> {
  const id = await port.repoIdentity();
  if (req.kind === "forget") {
    await port.clearRepoMemory(id.repoHash);
    return { exitCode: 0, stdout: `✓ Cleared memory for ${id.repoName}\n`, stderr: "" };
  }
  const snap = await port.loadRepoMemory(id);
  const { iso, epoch } = isoAndEpoch(port.now());
  if (req.kind === "metric") {
    const metrics = { ...snap.metrics, [req.name]: req.value };
    await port.saveRepoMemory({ ...snap, updated_at: iso, metrics });
    return { exitCode: 0, stdout: `✓ Updated metric ${req.name}=${req.value}\n`, stderr: "" };
  }
  if (req.kind === "decision") {
    const decisions = [
      ...snap.decisions,
      { type: req.type, summary: req.summary, ts: iso, weight: 1, timestamp: epoch },
    ];
    await port.saveRepoMemory({ ...snap, updated_at: iso, decisions });
    return { exitCode: 0, stdout: `✓ Recorded decision [${req.type}]\n`, stderr: "" };
  }
  if (req.kind === "fix-outcome") {
    const failures = recordFixOutcome(
      snap.failures,
      req.pattern,
      req.applied,
      req.resolved,
      iso,
      epoch,
    );
    await port.saveRepoMemory({ ...snap, updated_at: iso, failures });
    return { exitCode: 0, stdout: `✓ Recorded fix outcome for ${req.pattern}\n`, stderr: "" };
  }
  await port.saveRepoMemory({ ...decayMemoryEntries(snap, req.days, epoch), updated_at: iso });
  return { exitCode: 0, stdout: `✓ Applied memory decay (threshold=${req.days}d)\n`, stderr: "" };
}

/** Runs `shipwright memory` against an injected `MemoryCliPort`. */
export async function runMemory(
  argv: readonly string[],
  port: MemoryCliPort,
  version: string,
): Promise<MemoryRunOutcome> {
  const parsed = parseMemoryArgs(argv);
  if (!parsed.ok) {
    return { exitCode: 1, stdout: renderMemoryHelp(version), stderr: `✗ ${parsed.error}\n` };
  }
  const req = parsed.value;
  if (req.kind === "help") return { exitCode: 0, stdout: renderMemoryHelp(version), stderr: "" };
  if (
    req.kind === "capture" ||
    req.kind === "pattern" ||
    req.kind === "import" ||
    req.kind === "analyze-failure"
  ) {
    return handleCaptureAndPattern(req, port);
  }
  if (
    req.kind === "forget" ||
    req.kind === "metric" ||
    req.kind === "decision" ||
    req.kind === "fix-outcome" ||
    req.kind === "decay"
  ) {
    return handleMutations(req, port);
  }
  return handleReadOnly(req, port);
}

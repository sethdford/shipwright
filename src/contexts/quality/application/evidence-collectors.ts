/** Collector runners for `shipwright evidence` (F2 application helper). */
import {
  type EvidenceCollectorSpec,
  type EvidenceRecord,
  evaluateAssertions,
  generateFileMutations,
  isValidJson,
  serializeJson,
} from "../domain/evidence";
import type { EvidencePort } from "../evidence-ports";

export interface EvidenceIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

function checkAssertions(
  spec: EvidenceCollectorSpec,
  passed: boolean,
  body: string,
  io: EvidenceIO,
): { passed: boolean; failures: number } {
  if (!passed || !body) return { passed, failures: 0 };
  const failed = evaluateAssertions(spec.assertions, body);
  for (const a of failed) io.err(`⚠ [assertion] '${a}' not satisfied`);
  return { passed: failed.length === 0, failures: failed.length };
}

async function writeRecord(
  port: EvidencePort,
  io: EvidenceIO,
  name: string,
  type: string,
  passed: boolean,
  details: Readonly<Record<string, unknown>>,
): Promise<EvidenceRecord> {
  const record: EvidenceRecord = {
    name,
    type,
    passed,
    captured_at: port.nowIso(),
    captured_epoch: port.nowEpochSec(),
    details,
  };
  await port.writeEvidenceText(`${name}.json`, serializeJson(record));
  if (passed) io.out(`✓ [${type}] ${name}: passed`);
  else io.err(`✗ [${type}] ${name}: failed`);
  return record;
}

async function runHttpCollector(
  spec: EvidenceCollectorSpec,
  port: EvidencePort,
  io: EvidenceIO,
): Promise<EvidenceRecord> {
  const baseUrl = spec.baseUrl || `http://localhost:${port.defaultDashboardPort()}`;
  const url = spec.url || `${baseUrl}${spec.entrypoint ?? "/"}`;
  const method = spec.method || (spec.type === "webhook" ? "POST" : "GET");
  const expected = spec.expectedStatus ?? 200;
  io.out(`▸ [${spec.type}] ${spec.name}: ${method} ${url}`);
  const resp = await port.runHttpRequest({
    url,
    method,
    headers: spec.headers,
    body: spec.body,
    timeoutSec: spec.timeout ?? 30,
  });
  const statusOk =
    spec.type === "browser" ? resp.status >= 200 && resp.status < 400 : resp.status === expected;
  const { passed, failures } = checkAssertions(spec, statusOk, resp.body, io);
  return writeRecord(port, io, spec.name, spec.type, passed, {
    url,
    method,
    http_status: resp.status,
    expected_status: expected,
    response_size: resp.body.length,
    content_type: resp.contentType,
    valid_json: isValidJson(resp.body),
    assertion_failures: failures,
  });
}

async function runCommandCollector(
  spec: EvidenceCollectorSpec,
  port: EvidencePort,
  io: EvidenceIO,
): Promise<EvidenceRecord> {
  if (!spec.command) {
    io.err(`✗ [${spec.type}] ${spec.name}: no command specified`);
    return writeRecord(port, io, spec.name, spec.type, false, { error: "no command specified" });
  }
  const expected = spec.expectedExitCode ?? 0;
  io.out(`▸ [${spec.type}] ${spec.name}: ${spec.command}`);
  const r = await port.runShellCommand(spec.command, spec.timeout ?? 60);
  const { passed, failures } = checkAssertions(spec, r.exitCode === expected, r.output, io);
  return writeRecord(port, io, spec.name, spec.type, passed, {
    command: spec.command,
    exit_code: r.exitCode,
    expected_exit_code: expected,
    elapsed_seconds: r.elapsedSec,
    output_size: r.output.length,
    valid_json: isValidJson(r.output),
    output_preview: r.output.slice(0, 2000),
    assertion_failures: failures,
  });
}

/** Puts each mutant of a file in its place, runs the tests, and puts the file back. */
async function countCaughtMutants(
  file: string,
  testCommand: string,
  port: EvidencePort,
): Promise<{ readonly total: number; readonly caught: number }> {
  const content = await port.readRepoFile(file);
  const mutants = content === null ? [] : generateFileMutations(content);
  let caught = 0;
  try {
    for (const mutant of mutants) {
      await port.writeRepoFile(file, mutant);
      const r = await port.runShellCommand(testCommand, 30);
      if (r.exitCode !== 0) caught++;
    }
  } finally {
    if (content !== null && mutants.length > 0) await port.writeRepoFile(file, content);
  }
  return { total: mutants.length, caught };
}

async function runMutationCollector(
  spec: EvidenceCollectorSpec,
  port: EvidencePort,
  io: EvidenceIO,
): Promise<EvidenceRecord> {
  if (!spec.testCommand || !spec.targetFiles) {
    io.err(`✗ [mutation] ${spec.name}: testCommand and targetFiles required`);
    return writeRecord(port, io, spec.name, "mutation", false, {
      error: "testCommand and targetFiles required",
    });
  }
  const threshold = spec.mutationThreshold ?? 60;
  io.out(`▸ [mutation] ${spec.name}: testing mutation coverage (threshold: ${threshold}%)`);
  // Tests that fail on the real code would "catch" every mutant.
  const unchanged = await port.runShellCommand(spec.testCommand, 30);
  if (unchanged.exitCode !== 0) {
    io.err(`✗ [mutation] ${spec.name}: the tests fail before any change`);
    return writeRecord(port, io, spec.name, "mutation", false, {
      error: "the tests fail before any change",
      output: unchanged.output.slice(0, 2000),
    });
  }
  let totalMutants = 0;
  let killedMutants = 0;
  const files = spec.targetFiles.split("\n").map((s) => s.trim());
  for (const file of files.filter(Boolean)) {
    const found = await countCaughtMutants(file, spec.testCommand, port);
    totalMutants += found.total;
    killedMutants += found.caught;
  }
  const mutationScore = totalMutants > 0 ? Math.floor((killedMutants * 100) / totalMutants) : 0;
  const passed = totalMutants > 0 && mutationScore >= threshold;
  return writeRecord(port, io, spec.name, "mutation", passed, {
    total_mutants: totalMutants,
    killed_mutants: killedMutants,
    mutation_score: mutationScore,
    threshold,
  });
}

async function runPropertyCollector(
  spec: EvidenceCollectorSpec,
  port: EvidencePort,
  io: EvidenceIO,
): Promise<EvidenceRecord> {
  if (!spec.propertyCommand) {
    io.err(`✗ [property] ${spec.name}: propertyCommand required`);
    return writeRecord(port, io, spec.name, "property", false, {
      error: "propertyCommand required",
    });
  }
  const iterations = spec.iterations ?? 100;
  io.out(`▸ [property] ${spec.name}: running property test (${iterations} iterations)`);
  let passedCount = 0;
  let failedCount = 0;
  const counterexamples: Array<{ iteration: number; output: string }> = [];
  for (let i = 0; i < iterations; i++) {
    const r = await port.runShellCommand(spec.propertyCommand, 10);
    if (r.exitCode === 0) passedCount++;
    else {
      failedCount++;
      counterexamples.push({ iteration: i, output: r.output.slice(0, 200) });
    }
  }
  return writeRecord(port, io, spec.name, "property", failedCount === 0, {
    passed_count: passedCount,
    failed_count: failedCount,
    total_iterations: iterations,
    counterexamples,
  });
}

async function runInvariantCollector(
  spec: EvidenceCollectorSpec,
  port: EvidencePort,
  io: EvidenceIO,
): Promise<EvidenceRecord> {
  if (!spec.checkCommand) {
    io.err(`✗ [invariant] ${spec.name}: checkCommand required`);
    return writeRecord(port, io, spec.name, "invariant", false, {
      error: "checkCommand required",
    });
  }
  const invariantName = spec.invariantName || "unnamed";
  io.out(`▸ [invariant] ${spec.name}: checking invariant '${invariantName}'`);
  const r = await port.runShellCommand(spec.checkCommand, 30);
  return writeRecord(port, io, spec.name, "invariant", r.exitCode === 0, {
    invariant_name: invariantName,
    check_exit_code: r.exitCode,
    output: r.output.slice(0, 2000),
  });
}

export async function runSingleCollector(
  spec: EvidenceCollectorSpec,
  port: EvidencePort,
  io: EvidenceIO,
): Promise<EvidenceRecord | null> {
  switch (spec.type) {
    case "browser":
    case "api":
    case "webhook":
      return runHttpCollector(spec, port, io);
    case "cli":
    case "database":
    case "custom":
      return runCommandCollector(spec, port, io);
    case "mutation":
      return runMutationCollector(spec, port, io);
    case "property":
      return runPropertyCollector(spec, port, io);
    case "invariant":
      return runInvariantCollector(spec, port, io);
    default:
      io.err(`⚠ Unknown collector type: ${spec.type} (skipping ${spec.name})`);
      return null;
  }
}

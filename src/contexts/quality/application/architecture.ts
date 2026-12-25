/** Use case for `shipwright architecture` (F2 — depends on ports only). */
import { eventLine } from "../../../shared/kernel/event-log";
import type { ArchitecturePort } from "../architecture-ports";
import {
  evolveArchitectureModel,
  inferArchitectureModel,
  parseArchitectureArgs,
  renderArchitectureHelp,
  validateDiffAgainstModel,
} from "../domain/architecture";
import { serializeJsonPretty } from "../domain/regression";

export interface ArchitectureIO {
  out(line: string): void;
  err(line: string): void;
}

async function handleBuild(
  repoRoot: string | undefined,
  port: ArchitecturePort,
  io: ArchitectureIO,
): Promise<number> {
  if (!(await port.isEnabled(repoRoot))) {
    io.err("⚠ Architecture enforcer disabled — enable intelligence.architecture_enabled");
    io.out("{}");
    return 0;
  }
  const hash = await port.repoHash(repoRoot);
  const ts = port.nowIso();
  const snapshot = await port.scanRepo(repoRoot);
  const model = inferArchitectureModel(snapshot, hash, ts);
  const jsonText = serializeJsonPretty(model);
  const modelPath = await port.defaultModelPath(repoRoot);
  await port.writeModel(modelPath, jsonText);
  const fields = {
    layers: model.layers.length,
    patterns: model.patterns.length,
    repo_hash: hash,
  };
  await port.emitArchitectureEvent(
    "architecture.model_built",
    ts,
    fields,
    eventLine(ts, "architecture.model_built", fields),
  );
  io.err(
    `✓ Architecture model built: ${model.layers.length} layers, ${model.patterns.length} patterns`,
  );
  io.out(jsonText.trimEnd());
  return 0;
}

async function handleValidate(
  diff: string,
  modelFileArg: string | undefined,
  port: ArchitecturePort,
  io: ArchitectureIO,
): Promise<number> {
  if (!(await port.isEnabled())) {
    io.err("⚠ Architecture enforcer disabled");
    io.out("[]");
    return 0;
  }
  if (!diff) {
    io.err("✗ Usage: architecture validate <diff> [model_file]");
    return 1;
  }
  const modelPath = modelFileArg ?? (await port.defaultModelPath());
  const model = await port.readModel(modelPath);
  if (!model) {
    io.err("⚠ No architecture model found — run 'architecture build' first");
    io.out("[]");
    return 0;
  }
  const violations = validateDiffAgainstModel(diff, model);
  const ts = port.nowIso();
  for (const v of violations) {
    const fields = { severity: v.severity, pattern: v.pattern_broken.slice(0, 50) };
    await port.emitArchitectureEvent(
      "architecture.violation",
      ts,
      fields,
      eventLine(ts, "architecture.violation", fields),
    );
  }
  if (violations.length === 0) io.err("✓ No architecture violations found");
  else io.err(`⚠ ${violations.length} architecture violation(s) found`);
  io.out(serializeJsonPretty(violations).trimEnd());
  return 0;
}

async function handleEvolve(
  modelFileArg: string | undefined,
  summary: string,
  port: ArchitecturePort,
  io: ArchitectureIO,
): Promise<number> {
  if (!(await port.isEnabled())) {
    io.err("⚠ Architecture enforcer disabled");
    return 0;
  }
  const modelPath = modelFileArg ?? (await port.defaultModelPath());
  const model = await port.readModel(modelPath);
  if (!model) {
    io.err("⚠ No architecture model to evolve");
    return 0;
  }
  if (!summary) {
    io.err("✗ Usage: architecture evolve [model_file] <changes_summary>");
    return 1;
  }
  const ts = port.nowIso();
  const res = evolveArchitectureModel(model, summary, ts);
  if (res.evolved && res.updated) {
    await port.writeModel(modelPath, serializeJsonPretty(res.updated));
    const hash = await port.repoHash();
    const fields = { repo_hash: hash };
    await port.emitArchitectureEvent(
      "architecture.evolved",
      ts,
      fields,
      eventLine(ts, "architecture.evolved", fields),
    );
    io.err("✓ Architecture model evolved");
  } else {
    io.err("▸ No architectural evolution detected");
  }
  return 0;
}

export async function runArchitecture(
  args: readonly string[],
  version: string,
  port: ArchitecturePort,
  io: ArchitectureIO,
): Promise<number> {
  const action = parseArchitectureArgs(args);
  if (action.kind === "help") {
    io.out(renderArchitectureHelp(version));
    return 0;
  }
  if (action.kind === "unknown") {
    io.err(`✗ Unknown: ${action.subcommand}`);
    return 1;
  }
  if (action.kind === "build") return handleBuild(action.repoRoot, port, io);
  if (action.kind === "validate") return handleValidate(action.diff, action.modelFile, port, io);
  return handleEvolve(action.modelFile, action.summary, port, io);
}

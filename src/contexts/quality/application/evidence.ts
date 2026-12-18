/** Application use case for `shipwright evidence`. Pure F2 — depends only on EvidencePort. */
import {
  type ArtifactManifestEntry,
  computeQualityScore,
  type EvidenceCommand,
  type EvidenceManifest,
  type EvidenceRecord,
  type ManifestCollectorEntry,
  parseEvidencePolicy,
  parseJsonObject,
  serializeJson,
} from "../domain/evidence";
import {
  renderEvidenceHelp,
  renderEvidenceStatus,
  renderEvidenceTypes,
} from "../domain/evidence-render";
import type { EvidencePort } from "../evidence-ports";
import { type EvidenceIO, runSingleCollector } from "./evidence-collectors";

async function writeManifestSummary(
  entries: readonly ManifestCollectorEntry[],
  passed: number,
  failed: number,
  typeFilter: string,
  port: EvidencePort,
  io: EvidenceIO,
): Promise<void> {
  const manifest: EvidenceManifest = {
    captured_at: port.nowIso(),
    captured_epoch: port.nowEpochSec(),
    collector_count: entries.length,
    passed,
    failed,
    collectors: entries,
  };
  await port.writeEvidenceText("manifest.json", serializeJson(manifest));
  io.out("");
  if (failed === 0) io.out(`✓ All ${entries.length} collector(s) passed`);
  else io.err(`⚠ ${passed}/${entries.length} passed, ${failed} failed`);
  await port.emitEvent("evidence.captured", {
    total: entries.length,
    passed,
    failed,
    type: typeFilter || "all",
  });
}

async function handleCapture(
  typeFilter: string,
  port: EvidencePort,
  io: EvidenceIO,
): Promise<number> {
  const suffix = typeFilter ? ` (type: ${typeFilter})` : "";
  io.out(`▸ Capturing evidence${suffix}...`);
  const policy = parseEvidencePolicy(await port.readPolicyText());
  const selected = typeFilter
    ? policy.collectors.filter((c) => c.type === typeFilter)
    : policy.collectors;
  if (selected.length === 0) {
    io.err("⚠ No evidence collectors defined in policy — nothing to capture");
    return 0;
  }
  const entries: ManifestCollectorEntry[] = [];
  let passed = 0;
  let failed = 0;
  for (const spec of selected) {
    const record = await runSingleCollector(spec, port, io);
    if (!record) continue;
    if (record.passed) passed++;
    else failed++;
    entries.push({
      name: spec.name,
      type: spec.type,
      file: port.evidenceFilePath(spec.name),
      passed: record.passed,
    });
  }
  await writeManifestSummary(entries, passed, failed, typeFilter, port, io);
  return 0;
}

async function handleVerify(port: EvidencePort, io: EvidenceIO): Promise<number> {
  const manifest = parseJsonObject<EvidenceManifest>(await port.readEvidenceText("manifest.json"));
  if (!manifest) {
    io.err("✗ No evidence manifest found — run 'capture' first");
    return 1;
  }
  io.out("▸ Verifying evidence...");
  const policy = parseEvidencePolicy(await port.readPolicyText());
  const maxAgeSec = policy.artifactMaxAgeMinutes * 60;
  const ageSec = port.nowEpochSec() - (manifest.captured_epoch || 0);
  let allPassed = true;
  let failed = 0;
  if (policy.requireFreshArtifacts && ageSec > maxAgeSec) {
    io.err(`✗ Evidence is stale: captured ${ageSec}s ago (max: ${maxAgeSec}s)`);
    allPassed = false;
    failed++;
  } else {
    io.out(`▸ Evidence age: ${Math.floor(ageSec / 60)}m (max: ${policy.artifactMaxAgeMinutes}m)`);
  }
  for (const entry of manifest.collectors) {
    if (entry.passed) io.out(`✓ Collector '${entry.name}' (${entry.type}) passed`);
    else {
      io.err(`✗ Collector '${entry.name}' (${entry.type}) failed`);
      allPassed = false;
      failed++;
    }
  }
  const checked = manifest.collectors.length;
  io.out("");
  if (allPassed) {
    io.out(`✓ All ${checked} evidence check(s) passed`);
    await port.emitEvent("evidence.verified", { total: checked, result: "pass" });
    return 0;
  }
  io.err(`✗ ${failed} of ${checked} evidence check(s) failed`);
  await port.emitEvent("evidence.verified", { total: checked, result: "fail", failed });
  return 1;
}

async function handleStatus(port: EvidencePort, io: EvidenceIO): Promise<number> {
  const manifest = parseJsonObject<EvidenceManifest>(await port.readEvidenceText("manifest.json"));
  if (!manifest) {
    io.err("⚠ No evidence manifest found");
    return 0;
  }
  io.out(renderEvidenceStatus(manifest, port.manifestPath()));
  return 0;
}

async function handleQualityScore(port: EvidencePort, io: EvidenceIO): Promise<number> {
  const manifest = parseJsonObject<EvidenceManifest>(await port.readEvidenceText("manifest.json"));
  if (!manifest) {
    io.out("Evidence-based quality score: 0/100");
    return 0;
  }
  const mutRec = parseJsonObject<EvidenceRecord>(await port.readEvidenceText("mutation_test.json"));
  const propRec = parseJsonObject<EvidenceRecord>(
    await port.readEvidenceText("property_test.json"),
  );
  const invRec = parseJsonObject<EvidenceRecord>(
    await port.readEvidenceText("invariant_check.json"),
  );
  const score = computeQualityScore(manifest, mutRec, propRec, invRec);
  io.out(`Evidence-based quality score: ${score}/100`);
  await port.emitEvent("evidence.quality_score", { score });
  return 0;
}

async function handleArtifact(
  name: string,
  srcPath: string,
  port: EvidencePort,
  io: EvidenceIO,
): Promise<number> {
  const info = await port.captureArtifactFile(name, srcPath);
  if (!info) {
    io.err(`⚠ [artifact] ${name}: file not found`);
    return 1;
  }
  io.out(`▸ [artifact] ${name}: captured (${info.sha256.slice(0, 16)}...)`);
  const existing =
    parseJsonObject<ArtifactManifestEntry[]>(
      await port.readEvidenceText("artifacts-manifest.json"),
    ) ?? [];
  const next: ArtifactManifestEntry[] = [
    ...existing,
    { name, path: info.destPath, sha256: info.sha256, captured_at: port.nowIso() },
  ];
  await port.writeEvidenceText("artifacts-manifest.json", serializeJson(next));
  return 0;
}

export async function runEvidence(
  cmd: EvidenceCommand,
  port: EvidencePort,
  io: EvidenceIO,
): Promise<number> {
  switch (cmd.kind) {
    case "help":
      io.out(renderEvidenceHelp());
      return 0;
    case "types":
      io.out(renderEvidenceTypes());
      return 0;
    case "capture":
      return handleCapture(cmd.typeFilter, port, io);
    case "verify":
      return handleVerify(port, io);
    case "pre-pr":
      io.out("▸ Running pre-PR evidence check...");
      await handleCapture(cmd.typeFilter, port, io);
      return handleVerify(port, io);
    case "status":
      return handleStatus(port, io);
    case "quality-score":
      return handleQualityScore(port, io);
    case "artifact":
      return handleArtifact(cmd.name, cmd.path, port, io);
    case "unknown":
      io.err(`✗ Unknown subcommand: ${cmd.subcommand}`);
      io.out(renderEvidenceHelp());
      return 1;
  }
}

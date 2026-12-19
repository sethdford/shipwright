import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const MANIFEST_PATH = join(ROOT, "scripts/lib/pipeline-features.json");
const BASELINE_PATH = join(ROOT, "tools/arch/bash-probe-baseline.json");

export interface BashFeatureEntry {
  name: string;
  module: string;
  function: string;
  flag: string;
}

const PROBE_RE = /\btype\s+(?:-t\s+)?[A-Za-z0-9_"$-]+[^\n]*?(?:>\/dev\/null|2>\/dev\/null)/g;

export function verifyFeatureManifest(
  entries: readonly BashFeatureEntry[],
  root: string = ROOT,
): string[] {
  const problems: string[] = [];
  for (const entry of entries) {
    const abs = join(root, entry.module);
    if (!existsSync(abs)) {
      problems.push(`feature '${entry.name}': module '${entry.module}' does not exist`);
      continue;
    }
    const src = readFileSync(abs, "utf8");
    const fnRe = new RegExp(`^\\s*(?:function\\s+)?${entry.function}\\s*\\(\\s*\\)`, "m");
    if (!fnRe.test(src)) {
      problems.push(
        `feature '${entry.name}': function '${entry.function}' missing from ${entry.module}`,
      );
    }
  }
  return problems;
}

function listShellFiles(dir: string, out: string[] = []): string[] {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, item.name);
    if (item.isDirectory()) listShellFiles(full, out);
    else if (item.name.endsWith(".sh") && !item.name.endsWith("-test.sh")) out.push(full);
  }
  return out;
}

export function countProbes(source: string): number {
  let count = 0;
  for (const line of source.split("\n")) {
    if (/^\s*#/.test(line)) continue;
    const matches = line.match(PROBE_RE);
    if (matches) count += matches.length;
  }
  return count;
}

export function scanScriptProbes(root: string = ROOT): Record<string, number> {
  const scriptsDir = join(root, "scripts");
  const counts: Record<string, number> = {};
  for (const file of listShellFiles(scriptsDir).sort()) {
    const n = countProbes(readFileSync(file, "utf8"));
    if (n > 0) counts[relative(root, file)] = n;
  }
  return counts;
}

export function checkProbeRatchet(
  current: Record<string, number>,
  baseline: Record<string, number>,
): string[] {
  const violations: string[] = [];
  for (const [file, count] of Object.entries(current)) {
    const allowed = baseline[file] ?? 0;
    if (count > allowed) {
      violations.push(
        `bash-probe ratchet: ${file} has ${count} silent type probes (baseline ${allowed}); use an explicit feature manifest entry instead (#8816)`,
      );
    }
  }
  return violations;
}

if (import.meta.main) {
  const writeBaseline = process.argv.includes("--write-baseline");
  const entries = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as BashFeatureEntry[];
  const manifestErrors = verifyFeatureManifest(entries);
  const currentProbes = scanScriptProbes();

  if (writeBaseline) {
    writeFileSync(BASELINE_PATH, `${JSON.stringify(currentProbes, null, 2)}\n`);
    console.log(`wrote bash-probe baseline (${Object.keys(currentProbes).length} files)`);
    process.exit(manifestErrors.length ? 1 : 0);
  }

  const baseline = existsSync(BASELINE_PATH)
    ? (JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as Record<string, number>)
    : {};
  const violations = [...manifestErrors, ...checkProbeRatchet(currentProbes, baseline)];
  if (violations.length > 0) {
    for (const v of violations) console.error(`ARCH ${v}`);
    process.exit(1);
  }
}

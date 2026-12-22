/** Pure renderers for `shipwright evidence` CLI output. */
import { byCodeUnit } from "../../../shared/kernel/order";
import type { EvidenceManifest } from "./evidence";

export function renderEvidenceStatus(manifest: EvidenceManifest, manifestPath: string): string {
  const lines = [
    "Evidence Status",
    "━━━━━━━━━━━━━━━",
    `Manifest:    ${manifestPath}`,
    `Captured at: ${manifest.captured_at}`,
    `Collectors:  ${manifest.collector_count} (${manifest.passed} passed, ${manifest.failed} failed)`,
    "",
  ];
  const types = [...new Set(manifest.collectors.map((c) => c.type))].sort(byCodeUnit);
  for (const type of types) {
    lines.push(`  ${type}:`);
    for (const c of manifest.collectors.filter((x) => x.type === type)) {
      lines.push(`    ${c.passed ? "✓" : "✗"} ${c.name}`);
    }
  }
  return lines.join("\n");
}

export function renderEvidenceTypes(): string {
  return [
    "Supported evidence types:",
    "",
    "  browser     HTTP page load — verifies UI renders correctly",
    "  api         REST/GraphQL endpoint — verifies response status, body, content-type",
    "  database    Schema/migration check — verifies DB integrity via command",
    "  cli         Command execution — verifies exit code and output",
    "  webhook     Callback verification — verifies webhook endpoint responds",
    "  custom      User-defined script — any verification logic",
    "  mutation    Mutation testing — verifies test suite catches code mutations",
    "  property    Property-based testing — verifies properties hold over iterations",
    "  invariant   Invariant checking — verifies system invariants hold",
    "",
    "Configure collectors in config/policy.json under the 'evidence' section.",
  ].join("\n");
}

export function renderEvidenceHelp(): string {
  return [
    "Usage: shipwright evidence <command> [args]",
    "",
    "Commands:",
    "  capture [type]      Capture evidence (optionally filter by type)",
    "  verify              Verify evidence manifest and freshness",
    "  pre-pr [type]       Capture + verify (run before PR creation)",
    "  status              Show current evidence state grouped by type",
    "  types               List supported evidence types",
    "  quality-score       Compute quality score from evidence",
    "  artifact <name> <path>  Capture artifact with SHA-256 manifest",
    "",
    "Evidence Types:",
    "  browser     HTTP page load verification",
    "  api         REST/GraphQL endpoint checks",
    "  database    Schema/migration integrity",
    "  cli         Command execution and exit code",
    "  webhook     Callback endpoint verification",
    "  custom      User-defined verification scripts",
    "  mutation    Mutation testing (verify test suite catches mutations)",
    "  property    Property-based testing (verify properties hold)",
    "  invariant   Invariant checking (verify system invariants)",
    "",
    "Evidence collectors are defined in config/policy.json under the",
    "'evidence.collectors' array. Each collector specifies a type,",
    "target, and assertions.",
    "",
    "Part of the Code Factory pattern for machine-verifiable proof.",
  ].join("\n");
}

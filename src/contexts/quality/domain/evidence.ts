/** Pure F1 domain logic for `shipwright evidence` (machine-verifiable delivery proof). */

export type EvidenceCollectorType =
  | "browser"
  | "api"
  | "database"
  | "cli"
  | "webhook"
  | "custom"
  | "mutation"
  | "property"
  | "invariant";

export interface EvidenceCollectorSpec {
  readonly name: string;
  readonly type: string;
  readonly entrypoint?: string;
  readonly baseUrl?: string;
  readonly url?: string;
  readonly method?: string;
  readonly expectedStatus?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly timeout?: number;
  readonly command?: string;
  readonly expectedExitCode?: number;
  readonly assertions?: readonly string[];
  readonly testCommand?: string;
  readonly targetFiles?: string;
  readonly mutationThreshold?: number;
  readonly propertyCommand?: string;
  readonly iterations?: number;
  readonly checkCommand?: string;
  readonly invariantName?: string;
}

export interface EvidencePolicy {
  readonly artifactMaxAgeMinutes: number;
  readonly requireFreshArtifacts: boolean;
  readonly collectors: readonly EvidenceCollectorSpec[];
}

export interface EvidenceRecord {
  readonly name: string;
  readonly type: string;
  readonly passed: boolean;
  readonly captured_at: string;
  readonly captured_epoch: number;
  readonly details: Readonly<Record<string, unknown>>;
}

export interface ManifestCollectorEntry {
  readonly name: string;
  readonly type: string;
  readonly file: string;
  readonly passed: boolean;
}

export interface EvidenceManifest {
  readonly captured_at: string;
  readonly captured_epoch: number;
  readonly collector_count: number;
  readonly passed: number;
  readonly failed: number;
  readonly collectors: readonly ManifestCollectorEntry[];
}

export interface ArtifactManifestEntry {
  readonly name: string;
  readonly path: string;
  readonly sha256: string;
  readonly captured_at: string;
}

export type EvidenceCommand =
  | { readonly kind: "help" }
  | { readonly kind: "capture"; readonly typeFilter: string }
  | { readonly kind: "verify" }
  | { readonly kind: "pre-pr"; readonly typeFilter: string }
  | { readonly kind: "status" }
  | { readonly kind: "types" }
  | { readonly kind: "quality-score" }
  | { readonly kind: "artifact"; readonly name: string; readonly path: string }
  | { readonly kind: "unknown"; readonly subcommand: string };

export function parseEvidenceArgs(argv: readonly string[]): EvidenceCommand {
  const [sub, ...rest] = argv;
  if (!sub || sub === "help" || sub === "--help" || sub === "-h") return { kind: "help" };
  switch (sub) {
    case "capture":
      return { kind: "capture", typeFilter: rest[0] ?? "" };
    case "verify":
      return { kind: "verify" };
    case "pre-pr":
      return { kind: "pre-pr", typeFilter: rest[0] ?? "" };
    case "status":
      return { kind: "status" };
    case "types":
      return { kind: "types" };
    case "quality-score":
      return { kind: "quality-score" };
    case "artifact":
      return { kind: "artifact", name: rest[0] ?? "", path: rest[1] ?? "" };
    default:
      return { kind: "unknown", subcommand: sub };
  }
}

export function parseEvidencePolicy(raw: string | null): EvidencePolicy {
  const fallback: EvidencePolicy = {
    artifactMaxAgeMinutes: 30,
    requireFreshArtifacts: true,
    collectors: [],
  };
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as { evidence?: Record<string, unknown> };
    const ev = parsed?.evidence;
    if (!ev || typeof ev !== "object") return fallback;
    const maxAge =
      typeof ev.artifactMaxAgeMinutes === "number" && Number.isFinite(ev.artifactMaxAgeMinutes)
        ? ev.artifactMaxAgeMinutes
        : 30;
    const reqFresh =
      typeof ev.requireFreshArtifacts === "boolean" ? ev.requireFreshArtifacts : true;
    const collectors = Array.isArray(ev.collectors)
      ? (ev.collectors as EvidenceCollectorSpec[])
      : [];
    return { artifactMaxAgeMinutes: maxAge, requireFreshArtifacts: reqFresh, collectors };
  } catch {
    return fallback;
  }
}

export function isValidJson(text: string): boolean {
  if (!text.trim()) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function checkSingleAssertion(assertion: string, body: string): boolean {
  switch (assertion) {
    case "page-title-visible":
      return /<title>/i.test(body);
    case "websocket-connected":
    case "websocket-active":
      return /websocket|ws:\/\//i.test(body);
    case "status-ok":
      return /"status"/i.test(body);
    case "response-has-version":
      return /"version"/i.test(body);
    case "valid-json-output":
    case "valid-json":
      return isValidJson(body);
    case "has-pipeline-state":
      return /pipeline|status|stage/i.test(body);
    case "stage-list-rendered":
      return /stage|pipeline/i.test(body);
    case "progress-indicator-visible":
      return /progress|percent|stage/i.test(body);
    case "schema-valid":
    case "db-accessible":
      return /schema|version|ok|healthy/i.test(body);
    default:
      return body.toLowerCase().includes(assertion.replace(/-/g, " ").toLowerCase());
  }
}

export function evaluateAssertions(
  assertions: readonly string[] | undefined,
  responseBody: string,
): readonly string[] {
  if (!assertions || assertions.length === 0) return [];
  const failed: string[] = [];
  for (const a of assertions) {
    if (!a) continue;
    if (!checkSingleAssertion(a, responseBody)) failed.push(a);
  }
  return failed;
}

export function generateFileMutations(content: string): readonly string[] {
  const mutants: string[] = [];
  if (content.includes("==")) mutants.push(content.replaceAll("==", "!="));
  if (content.includes("!=")) mutants.push(content.replaceAll("!=", "=="));
  if (content.includes("-gt")) mutants.push(content.replaceAll("-gt", "-lt"));
  if (content.includes("-lt")) mutants.push(content.replaceAll("-lt", "-gt"));
  if (content.includes("exit 0")) mutants.push(content.replaceAll("exit 0", "exit 1"));
  if (/trap.*ERR/.test(content)) mutants.push(content.replace(/^trap /gm, "#trap "));
  return mutants;
}

export function computeQualityScore(
  manifest: EvidenceManifest,
  mutationRecord: EvidenceRecord | null,
  propertyRecord: EvidenceRecord | null,
  invariantRecord: EvidenceRecord | null,
): number {
  let mutationScore = 0;
  if (mutationRecord?.passed) {
    const raw = Number(mutationRecord.details.mutation_score ?? 0);
    mutationScore = Number.isFinite(raw) ? raw : 0;
  }
  let propertyScore = 0;
  if (propertyRecord) {
    const failed = Number(propertyRecord.details.failed_count ?? 0);
    if (failed === 0) propertyScore = 100;
  }
  let invariantScore = 0;
  if (invariantRecord) {
    invariantScore = invariantRecord.passed ? 100 : 50;
  }
  const collectorPassRate =
    manifest.collector_count > 0
      ? Math.floor((manifest.passed * 100) / manifest.collector_count)
      : 0;
  const weighted = Math.floor(
    (mutationScore * 30 + propertyScore * 25 + invariantScore * 25 + collectorPassRate * 20) / 100,
  );
  return Math.min(100, Math.max(0, weighted));
}

export function serializeJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function parseJsonObject<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

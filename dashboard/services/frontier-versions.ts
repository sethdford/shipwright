/**
 * The scorecards of versions v8 to v18 for GET /api/frontier/vN: what a version ships (the catalog)
 * and how often its commands left a record in ~/.shipwright/vN-telemetry.json.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { EARLY_VERSIONS } from "./frontier-catalog-v8-to-v13.js";
import { LATE_VERSIONS } from "./frontier-catalog-v14-to-v18.js";
import { packageVersion, readJsonObject } from "./shipwright-files.js";

export interface FrontierEngine {
  readonly id: string;
  readonly name: string;
  readonly command: string;
  readonly detail: string;
  /** Where it comes from or belongs; which of these a version uses is up to its catalog entry. */
  readonly paperRef?: string;
  readonly sourceTrack?: string;
  readonly domain?: string;
  readonly layer?: string;
  readonly pillar?: string;
}

export interface FrontierVersion {
  /** As in the address, for example "v13". */
  readonly version: string;
  /** Fixed facts that the answer repeats, such as the ADR. */
  readonly facts: Readonly<Record<string, string | number>>;
  /** Counters in the version's telemetry file. A version without them keeps no telemetry. */
  readonly counters?: readonly string[];
  readonly engines: readonly FrontierEngine[];
}

type Telemetry = Readonly<Record<string, unknown>>;

export interface FrontierScorecard {
  readonly schema: 1;
  readonly version: string;
  readonly totalEngines: number;
  readonly telemetry?: Telemetry;
  readonly engines: ReadonlyArray<FrontierEngine & { readonly status: "available" }>;
  readonly [fact: string]: unknown;
}

const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;

function provedGuards(auditPath: string): number {
  try {
    if (!existsSync(auditPath)) return 0;
    const lines = readFileSync(auditPath, "utf8").split("\n");
    return lines.filter((line) => line.includes("PROVED_BYPASS_FREE")).length;
  } catch {
    return 0;
  }
}

const digestOf = (value: unknown): string | null =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value) ? value : null;

const holds67 = (value: unknown): boolean => Array.isArray(value) && value.length === 67;

function receiptOnDisk(swDir: string): { readonly digest: string | null; readonly validShape: boolean } {
  const raw = readJsonObject(join(swDir, "v15-machine-receipt.json"));
  const digest = digestOf(raw.canonicalDigest);
  const validShape =
    raw.schema === "machine-proof-receipt-v1" &&
    raw.algorithm === "WOTS-SHA256-w16" &&
    digest !== null &&
    holds67(raw.wotsPublicKeyChains) &&
    holds67(raw.wotsSignatureChains);
  return { digest, validShape };
}

/** What a version records besides its counters. */
const EXTRAS: Readonly<Record<string, (raw: Telemetry, swDir: string) => Telemetry>> = {
  v9: (raw, swDir) => ({
    guardsProvedZ3: Math.max(count(raw.guardsProvedZ3), provedGuards(join(swDir, "guard-audit.jsonl"))),
    alphaEvolveSpeedupRatio: typeof raw.alphaEvolveSpeedupRatio === "number" ? raw.alphaEvolveSpeedupRatio : null,
  }),
  v15: (raw, swDir) => {
    const receipt = receiptOnDisk(swDir);
    return {
      lastReceiptDigest: digestOf(raw.lastReceiptDigest) ?? receipt.digest,
      lastReceiptVerifiedOnDisk: receipt.validShape,
    };
  },
};

function telemetryOf({ version, counters }: FrontierVersion, home: string): Telemetry | undefined {
  if (!counters) return undefined;
  const swDir = join(home, ".shipwright");
  const raw = readJsonObject(join(swDir, `${version}-telemetry.json`));
  return {
    ...Object.fromEntries(counters.map((name) => [name, count(raw[name])])),
    ...EXTRAS[version]?.(raw, swDir),
    lastUpdatedAt: typeof raw.lastUpdatedAt === "string" ? raw.lastUpdatedAt : null,
  };
}

const VERSIONS = new Map([...EARLY_VERSIONS, ...LATE_VERSIONS].map((entry) => [entry.version, entry]));

/** The scorecard of a version such as "v13", or null when there is no such card. */
export function loadFrontierScorecard(
  version: string,
  home: string,
  installed?: string,
): FrontierScorecard | null {
  const entry = VERSIONS.get(version);
  if (!entry) return null;
  const telemetry = telemetryOf(entry, home);
  return {
    schema: 1,
    version: installed ?? packageVersion(`${version.slice(1)}.0.0`),
    ...entry.facts,
    totalEngines: entry.engines.length,
    ...(telemetry ? { telemetry } : {}),
    engines: entry.engines.map((engine) => ({ ...engine, status: "available" })),
  };
}

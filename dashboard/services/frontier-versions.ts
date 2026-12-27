/**
 * The scorecards of versions v13 to v15 for GET /api/frontier/vN: what a version ships (the catalog)
 * and how often its commands left a record in ~/.shipwright/vN-telemetry.json.
 */
import { join } from "node:path";
import type { FrontierEngine, FrontierVersion } from "./frontier-catalog.js";
import { VERSIONS as CATALOG } from "./frontier-catalog-v13-to-v15.js";
import { packageVersion, readJsonObject } from "./shipwright-files.js";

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

const VERSIONS = new Map(CATALOG.map((entry) => [entry.version, entry]));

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

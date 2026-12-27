import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleFrontierRoute } from "../routes/frontier.js";

/** ADR, number of commands and one of the counters of each version. */
const CARDS: ReadonlyArray<readonly [string, string, number, string]> = [
  ["v13", "ADR-0038", 3, "lratProofsVerified"],
  ["v14", "ADR-0039", 5, "leanTheoremsProved"],
  ["v15", "ADR-0040", 3, "cetBinariesAudited"],
];

interface Card {
  readonly version: string;
  readonly adr: string;
  readonly totalEngines: number;
  readonly telemetry?: Record<string, unknown>;
  readonly engines: ReadonlyArray<{ id: string; name: string; command: string; detail: string; status: string }>;
}

let home: string;
const keep = (file: string, text: string) => writeFileSync(join(home, ".shipwright", file), text);

async function get(version: string, installed?: string): Promise<Card | null> {
  const url = new URL(`http://127.0.0.1:8767/api/frontier/${version}`);
  const res = await handleFrontierRoute(new Request(url), url, { home, version: installed });
  return res ? ((await res.json()) as Card) : null;
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sw-versions-"));
  mkdirSync(join(home, ".shipwright"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("GET /api/frontier/v13 to v15", () => {
  it.each(CARDS)("%s answers with its commands and claims no use without a record", async (version, adr, engines, counter) => {
    const card = await get(version, "18.2.0");
    expect(card).toMatchObject({ schema: 1, version: "18.2.0", adr, totalEngines: engines });
    expect(card?.engines).toHaveLength(engines);
    for (const engine of card?.engines ?? []) {
      expect(engine.id.startsWith(`${version.toUpperCase()}_`)).toBe(true);
      expect([engine.name, engine.command, engine.detail].every(Boolean)).toBe(true);
      expect(engine.status).toBe("available");
    }
    expect(card?.telemetry).toMatchObject({ [counter]: 0, lastUpdatedAt: null });
  });

  it.each(CARDS)("%s counts what its commands recorded", async (version, _adr, _engines, counter) => {
    const at = "2026-12-22T00:00:00.000Z";
    keep(`${version}-telemetry.json`, JSON.stringify({ [counter]: 7, lastUpdatedAt: at }));
    expect((await get(version))?.telemetry).toMatchObject({ [counter]: 7, lastUpdatedAt: at });
    keep(`${version}-telemetry.json`, JSON.stringify({ [counter]: -4, lastUpdatedAt: 5 }));
    expect((await get(version))?.telemetry).toMatchObject({ [counter]: 0, lastUpdatedAt: null });
    keep(`${version}-telemetry.json`, "{ broken");
    expect((await get(version))?.telemetry).toMatchObject({ [counter]: 0, lastUpdatedAt: null });
  });

  it("names the installed version when the server does not", async () => {
    expect((await get("v15"))?.version).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("has no card for other versions", async () => {
    for (const version of ["v5", "v12", "v16", "v19", "v99", "v", "vconstructor"]) expect(await get(version)).toBeNull();
  });

  it("v15 shows a receipt only when it has the shape of a signed one", async () => {
    const digest = "a".repeat(64);
    const chains = Array.from({ length: 67 }, () => "b".repeat(64));
    const receipt = {
      schema: "machine-proof-receipt-v1",
      algorithm: "WOTS-SHA256-w16",
      canonicalDigest: digest,
      wotsPublicKeyChains: chains,
      wotsSignatureChains: chains,
    };
    keep("v15-machine-receipt.json", JSON.stringify(receipt));
    expect((await get("v15"))?.telemetry).toMatchObject({ lastReceiptDigest: digest, lastReceiptVerifiedOnDisk: true });
    keep("v15-machine-receipt.json", JSON.stringify({ ...receipt, wotsSignatureChains: chains.slice(1) }));
    expect((await get("v15"))?.telemetry).toMatchObject({ lastReceiptVerifiedOnDisk: false });
  });
});

/**
 * Shipwright v17.0 Pillar 4 (ADR-0042): Pure F1 Multi-Ecosystem Lockfile Parser
 * (`Cargo.lock`, `package-lock.json`, `bun.lock`) -> CycloneDX 1.6 SBOM + OSV Matcher.
 */
import { machineSha256Hex } from "./machine-receipt";
import type { AdvisoryEntry, SbomPackage } from "./supply-chain-release";

export interface CycloneDxComponent {
  readonly type: "library";
  readonly name: string;
  readonly version: string;
  readonly purl: string;
  readonly hashes: readonly { readonly alg: "SHA-256" | "SHA-512"; readonly content: string }[];
}

export interface CycloneDx16Bom {
  readonly bomFormat: "CycloneDX";
  readonly specVersion: "1.6";
  readonly version: number;
  readonly components: readonly CycloneDxComponent[];
}

type Ecosystem = "cargo" | "npm" | "bun";

export interface ParsedLockfileResult {
  readonly ecosystem: Ecosystem;
  readonly packages: readonly SbomPackage[];
  readonly lockfileDigests: Readonly<Record<string, string>>;
  readonly cycloneDx: CycloneDx16Bom;
}

/** License data is not in a lockfile. */
const NO_LICENSE = "NOASSERTION";

type LockedPackage = SbomPackage & Pick<CycloneDxComponent, "hashes">;

/**
 * `sha256` identifies the pinned artifact: the registry's checksum, or the SHA-256 of its integrity
 * string. It is empty when the lockfile pins nothing, which the SBOM audit reports as a violation.
 */
function fromIntegrity(name: string, version: string, integrity: string): LockedPackage {
  const sha512 = /^sha512-([A-Za-z0-9+/]{86}==)$/.exec(integrity)?.[1];
  return {
    name,
    version,
    sha256: integrity ? machineSha256Hex(integrity) : "",
    license: NO_LICENSE,
    hashes: sha512 ? [{ alg: "SHA-512", content: base64ToHex(sha512) }] : [],
  };
}

function base64ToHex(b64: string): string {
  return Array.from(atob(b64), (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
}

function parseCargoLock(raw: string): readonly LockedPackage[] {
  const pkgs: LockedPackage[] = [];
  const blocks = raw.split(/^\[\[package\]\]/m).slice(1);
  for (const blk of blocks) {
    const name = /^name\s*=\s*"([^"]+)"/m.exec(blk)?.[1];
    const version = /^version\s*=\s*"([^"]+)"/m.exec(blk)?.[1];
    const sha256 = /^checksum\s*=\s*"([0-9a-f]{64})"/m.exec(blk)?.[1] ?? "";
    const local = !sha256 && !/^source\s*=/m.test(blk);
    if (!name || !version || local) continue;
    pkgs.push({
      name,
      version,
      sha256,
      license: NO_LICENSE,
      hashes: sha256 ? [{ alg: "SHA-256", content: sha256 }] : [],
    });
  }
  return pkgs;
}

function parsePackageLockJson(raw: string): readonly LockedPackage[] {
  try {
    const doc = JSON.parse(raw) as {
      packages?: Record<
        string,
        { version?: string; integrity?: string; license?: string; link?: boolean }
      >;
    };
    const pkgs: LockedPackage[] = [];
    for (const [k, meta] of Object.entries(doc.packages ?? {})) {
      const name = k.replace(/^.*node_modules\//, "");
      if (!name || !k.includes("node_modules/") || !meta.version || meta.link) continue;
      const locked = fromIntegrity(name, meta.version, meta.integrity ?? "");
      pkgs.push(meta.license ? { ...locked, license: meta.license } : locked);
    }
    return pkgs;
  } catch {
    return [];
  }
}

/** One line per package: `"key": ["name@version", "registry", {...}, "sha512-..."],`. */
function parseBunLock(raw: string): readonly LockedPackage[] {
  const pkgs: LockedPackage[] = [];
  for (const m of raw.matchAll(/^[ \t]*"[^"\n]+": *\["([^"\n]+)"(.*)$/gm)) {
    const spec = m[1] ?? "";
    const rest = (m[2] ?? "").trimEnd();
    if (!/\],?$/.test(rest)) continue;
    const at = spec.lastIndexOf("@");
    const version = spec.slice(at + 1);
    if (at <= 0 || !version || version.startsWith("workspace:")) continue;
    const integrity = /"(sha\d+-[A-Za-z0-9+/=]+)"\],?$/.exec(rest)?.[1] ?? "";
    pkgs.push(fromIntegrity(spec.slice(0, at), version, integrity));
  }
  return pkgs;
}

function dedupePackages(pkgs: readonly LockedPackage[]): readonly LockedPackage[] {
  const seen = new Set<string>();
  const out: LockedPackage[] = [];
  for (const p of pkgs) {
    const key = `${p.name}@${p.version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

function parsedFor(ecosystem: Ecosystem, raw: string) {
  if (ecosystem === "cargo") return parseCargoLock(raw);
  if (ecosystem === "npm") return parsePackageLockJson(raw);
  return parseBunLock(raw);
}

function ecosystemFor(lower: string): Ecosystem {
  if (lower.endsWith("cargo.lock")) return "cargo";
  if (lower.endsWith("package-lock.json")) return "npm";
  return "bun";
}

/** Parses real Cargo.lock, package-lock.json, or bun.lock into CycloneDX 1.6 SBOM + digests. */
export function parseLockfileToCycloneDx(filePath: string, raw: string): ParsedLockfileResult {
  const lower = filePath.toLowerCase();
  const ecosystem: Ecosystem = ecosystemFor(lower);
  const parsed = parsedFor(ecosystem, raw);
  const packages = dedupePackages(parsed);
  const lockfileDigests: Record<string, string> = {};
  const purlPrefix = ecosystem === "cargo" ? "pkg:cargo" : "pkg:npm";
  const components: CycloneDxComponent[] = [];
  for (const p of packages) {
    lockfileDigests[`${p.name}@${p.version}`] = p.sha256;
    components.push({
      type: "library",
      name: p.name,
      version: p.version,
      purl: `${purlPrefix}/${p.name}@${p.version}`,
      hashes: p.hashes,
    });
  }
  return {
    ecosystem,
    packages,
    lockfileDigests,
    cycloneDx: { bomFormat: "CycloneDX", specVersion: "1.6", version: 1, components },
  };
}

/** Matches an OSV/advisory JSON array against parsed SBOM packages. */
export function matchLockfileAdvisories(
  packages: readonly SbomPackage[],
  advisories: readonly AdvisoryEntry[],
): readonly AdvisoryEntry[] {
  const installed = new Set(packages.map((p) => p.name));
  return advisories.filter((a) => installed.has(a.packageName));
}

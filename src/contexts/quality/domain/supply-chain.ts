/** Pure MCP & Skill Supply-Chain Pinning & Poisoning Detector (F1 — no I/O). */

export interface SupplyChainAsset {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly content: string;
}

export interface SupplyChainPin {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}

export interface SupplyChainLockfile {
  readonly schema: 1;
  readonly generatedAt: string;
  readonly pins: readonly SupplyChainPin[];
}

export interface SupplyChainViolation {
  readonly kind: "tampered" | "unpinned" | "missing" | "poisoned";
  readonly path: string;
  readonly detail: string;
}

export interface SupplyChainAudit {
  readonly passed: boolean;
  readonly checked: number;
  readonly violations: readonly SupplyChainViolation[];
}

const POISON_PATTERNS: readonly { readonly label: string; readonly re: RegExp }[] = [
  { label: "prompt override directive", re: /ignore\s+(?:all\s+)?previous\s+instructions/i },
  { label: "hidden zero-width unicode", re: /[\u200B-\u200F\u202A-\u202E\u2060-\u206F]/ },
  { label: "remote pipe-to-shell", re: /curl\s+[^|\n]+\|\s*(?:ba)?sh\b/i },
  {
    label: "token exfiltration",
    re: /\$(?:GH_TOKEN|GITHUB_TOKEN|ANTHROPIC_API_KEY)\b.*https?:\/\//i,
  },
];

export function detectAssetPoisoning(path: string, content: string): SupplyChainViolation[] {
  const out: SupplyChainViolation[] = [];
  for (const p of POISON_PATTERNS) {
    if (p.re.test(content)) {
      out.push({ kind: "poisoned", path, detail: `detected ${p.label}` });
    }
  }
  return out;
}

export function buildSupplyChainLock(
  assets: readonly SupplyChainAsset[],
  generatedAt: string,
): SupplyChainLockfile {
  const pins = [...assets]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((a) => ({ path: a.path, sha256: a.sha256, bytes: a.bytes }));
  return { schema: 1, generatedAt, pins };
}

export function verifySupplyChainPins(
  lock: SupplyChainLockfile,
  currentAssets: readonly SupplyChainAsset[],
): SupplyChainAudit {
  const violations: SupplyChainViolation[] = [];
  const byPath = new Map(currentAssets.map((a) => [a.path, a]));
  const pinnedPaths = new Set<string>();

  for (const pin of lock.pins) {
    pinnedPaths.add(pin.path);
    const cur = byPath.get(pin.path);
    if (!cur) {
      violations.push({ kind: "missing", path: pin.path, detail: "pinned asset deleted" });
      continue;
    }
    if (cur.sha256 !== pin.sha256) {
      violations.push({
        kind: "tampered",
        path: pin.path,
        detail: `sha256 mismatch (expected ${pin.sha256.slice(0, 12)}, got ${cur.sha256.slice(0, 12)})`,
      });
    }
    violations.push(...detectAssetPoisoning(cur.path, cur.content));
  }

  for (const cur of currentAssets) {
    if (!pinnedPaths.has(cur.path)) {
      violations.push({ kind: "unpinned", path: cur.path, detail: "new unpinned skill/MCP file" });
      violations.push(...detectAssetPoisoning(cur.path, cur.content));
    }
  }
  return { passed: violations.length === 0, checked: currentAssets.length, violations };
}

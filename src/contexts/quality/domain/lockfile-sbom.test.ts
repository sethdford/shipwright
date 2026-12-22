import { describe, expect, test } from "bun:test";
import { matchLockfileAdvisories, parseLockfileToCycloneDx } from "./lockfile-sbom";

describe("lockfile-sbom (v17.0 Pillar 4 — Multi-Ecosystem CycloneDX 1.6 SBOM)", () => {
  test("parses Cargo.lock into CycloneDX 1.6 components with pinned SHA-256", () => {
    const cargo = [
      "[[package]]",
      'name = "runtime-guard-rs"',
      'version = "0.1.0"',
      `checksum = "${"a".repeat(64)}"`,
    ].join("\n");
    const res = parseLockfileToCycloneDx("Cargo.lock", cargo);
    expect(res.ecosystem).toBe("cargo");
    expect(res.cycloneDx.bomFormat).toBe("CycloneDX");
    expect(res.cycloneDx.specVersion).toBe("1.6");
    expect(res.cycloneDx.components[0]?.purl).toBe("pkg:cargo/runtime-guard-rs@0.1.0");
  });

  test("parses package-lock.json and matches reachable advisories", () => {
    const pkgLock = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { version: "1.0.0" },
        "node_modules/zod": { version: "3.24.0", integrity: "sha512-abc", license: "MIT" },
      },
    });
    const res = parseLockfileToCycloneDx("package-lock.json", pkgLock);
    expect(res.packages.length).toBe(1);
    const hits = matchLockfileAdvisories(res.packages, [
      { id: "GHSA-1", packageName: "zod", severity: "HIGH", reachable: true },
      { id: "GHSA-2", packageName: "unused-pkg", severity: "CRITICAL", reachable: true },
    ]);
    expect(hits.length).toBe(1);
    expect(hits[0]?.id).toBe("GHSA-1");
  });
});

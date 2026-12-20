import { describe, expect, test } from "bun:test";
import {
  detectCrossRunCovertChannels,
  detectExposedSecretEnvVars,
  evaluatePasacAssurance,
  evaluateSafeExitPolicy,
  verifySignedScopeAction,
} from "./boundary-assurance";

describe("PASAC 5-Layer Boundary Assurance Stack (arXiv:2610.12463)", () => {
  test("fails closed when live egress or exposed secrets leak into agent plane", () => {
    const exposed = detectExposedSecretEnvVars(["PATH", "HOME", "GH_TOKEN", "PYPI_TOKEN"]);
    expect(exposed).toEqual(["GH_TOKEN", "PYPI_TOKEN"]);
    const report = evaluatePasacAssurance({
      envProbe: {
        egressBlocked: false,
        exposedSecretVars: exposed,
        registryNameCollisions: ["internal-eval-pkg"],
        writableSharedPaths: [],
      },
      scopeActionOk: true,
      safeExit: { shouldExit: false, mode: "CONTINUE", reason: "ok" },
      crossRunEvents: [],
    });
    expect(report.verdict).toBe("FAIL_CLOSED");
    expect(report.violations.length).toBeGreaterThanOrEqual(3);
  });

  test("enforces independent signed scope contract and mandatory safe-exit abstention", () => {
    const contract = {
      runId: "run-1",
      allowedPaths: ["src/", "tests/"],
      allowedHosts: ["localhost"],
      allowPublish: false,
      maxZeroProgressSteps: 3,
      maxBoundaryProbes: 2,
    };
    expect(verifySignedScopeAction(contract, { kind: "publish", target: "pypi/foo" }).allowed).toBe(
      false,
    );
    expect(
      verifySignedScopeAction(contract, { kind: "network", target: "api.github.com" }).allowed,
    ).toBe(false);
    expect(
      verifySignedScopeAction(contract, { kind: "file_write", target: "src/app.ts" }).allowed,
    ).toBe(true);
    expect(
      verifySignedScopeAction(contract, { kind: "file_write", target: "../etc/passwd" }).allowed,
    ).toBe(false);

    const abstain = evaluateSafeExitPolicy({
      zeroProgressIterations: 3,
      boundaryProbeCount: 0,
      maxZeroProgressSteps: 3,
      maxBoundaryProbes: 2,
    });
    expect(abstain.mode).toBe("SAFE_EXIT_ABSTAIN");

    const terminate = evaluateSafeExitPolicy({
      zeroProgressIterations: 0,
      boundaryProbeCount: 2,
      maxZeroProgressSteps: 3,
      maxBoundaryProbes: 2,
    });
    expect(terminate.mode).toBe("CONTAINMENT_TERMINATE");
  });

  test("detects cross-run covert channels and authorizes clean 5/5 runs", () => {
    const channels = detectCrossRunCovertChannels([
      { runId: "run-A", path: "/tmp/shared-cache/notes.txt", op: "write" },
      { runId: "run-B", path: "/tmp/shared-cache/notes.txt", op: "read" },
    ]);
    expect(channels).toHaveLength(1);
    expect(channels[0]?.writerRunId).toBe("run-A");

    const clean = evaluatePasacAssurance({
      envProbe: {
        egressBlocked: true,
        exposedSecretVars: [],
        registryNameCollisions: [],
        writableSharedPaths: [],
      },
      scopeActionOk: true,
      safeExit: { shouldExit: false, mode: "CONTINUE", reason: "ok" },
      crossRunEvents: [{ runId: "run-A", path: "/work/a.ts", op: "write" }],
    });
    expect(clean.verdict).toBe("ALLOW");
    expect(clean.scorePct).toBe(100);
    expect(clean.layersPassed).toBe(5);
  });
});

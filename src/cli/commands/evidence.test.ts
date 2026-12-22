import { describe, expect, test } from "bun:test";
import type { EvidencePort } from "../../contexts/quality";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { evidenceCommand } from "./evidence";

function makePort(policyJson: string): { port: EvidencePort; files: Map<string, string> } {
  const files = new Map<string, string>();
  const port: EvidencePort = {
    nowIso: () => "2026-01-01T00:00:00Z",
    nowEpochSec: () => 1_700_000_000,
    defaultDashboardPort: () => 8767,
    evidenceFilePath: (name) => `/tmp/repo/.claude/evidence/${name}.json`,
    manifestPath: () => "/tmp/repo/.claude/evidence/manifest.json",
    readPolicyText: async () => policyJson,
    readEvidenceText: async (rel) => files.get(rel) ?? null,
    writeEvidenceText: async (rel, text) => {
      files.set(rel, text);
    },
    readRepoFile: async () => 'if [[ "$x" -gt 0 ]]; then exit 0; fi',
    writeRepoFile: async () => {},
    runShellCommand: async () => ({
      exitCode: 0,
      output: '{"status":"ok","version":"1.0"}',
      elapsedSec: 0,
    }),
    runHttpRequest: async () => ({
      status: 200,
      body: '{"status":"ok"}',
      contentType: "application/json",
    }),
    captureArtifactFile: async (name) => ({
      destPath: `/tmp/repo/.claude/evidence/artifacts/${name}`,
      sha256: "abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890",
    }),
    emitEvent: async () => {},
  };
  return { port, files };
}

describe("evidence CLI command", () => {
  test("capture, verify, status, quality-score, artifact, and types work end-to-end", async () => {
    const policy = JSON.stringify({
      evidence: {
        artifactMaxAgeMinutes: 60,
        requireFreshArtifacts: true,
        collectors: [
          {
            name: "cli-echo",
            type: "cli",
            command: "echo ok",
            expectedExitCode: 0,
            assertions: ["status-ok", "response-has-version"],
          },
        ],
      },
    });
    const { port, files } = makePort(policy);

    const ioCap = captureIO();
    expect(
      await evidenceCommand.run(
        ["capture", "cli"],
        commandContext(ioCap, undefined, {}, undefined, { evidence: port }),
      ),
    ).toBe(0);
    expect(files.has("cli-echo.json")).toBe(true);
    expect(files.has("manifest.json")).toBe(true);

    const ioVer = captureIO();
    expect(
      await evidenceCommand.run(
        ["verify"],
        commandContext(ioVer, undefined, {}, undefined, { evidence: port }),
      ),
    ).toBe(0);
    expect(ioVer.outLines.join("\n")).toContain("All 1 evidence check(s) passed");

    const ioStatus = captureIO();
    expect(
      await evidenceCommand.run(
        ["status"],
        commandContext(ioStatus, undefined, {}, undefined, { evidence: port }),
      ),
    ).toBe(0);
    expect(ioStatus.outLines.join("\n")).toContain("Collectors:");

    const ioArt = captureIO();
    expect(
      await evidenceCommand.run(
        ["artifact", "build-log", "build.txt"],
        commandContext(ioArt, undefined, {}, undefined, { evidence: port }),
      ),
    ).toBe(0);
    expect(files.get("artifacts-manifest.json")).toContain("build-log");

    const ioScore = captureIO();
    expect(
      await evidenceCommand.run(
        ["quality-score"],
        commandContext(ioScore, undefined, {}, undefined, { evidence: port }),
      ),
    ).toBe(0);
    expect(ioScore.outLines.join("\n")).toContain("Evidence-based quality score:");
  });
});

import { describe, expect, test } from "bun:test";
import {
  evaluateDiskSpaceGb,
  evaluateNodeVersion,
  evaluateTerm,
  evaluateTerminalProgram,
  evaluateTmuxVersion,
  parseAdaptiveSamples,
  parseDaemonIntelligence,
  parseDoctorArgs,
  parseGitHubOwnerRepo,
  parseHeartbeatCounts,
  parseTrackerConfig,
  renderDoctorSummary,
} from "./doctor";
import {
  DEFAULT_BUDGET_JSON,
  DEFAULT_DAEMON_CONFIG_JSON,
  DEFAULT_SETTINGS_JSON,
} from "./doctor-templates";

describe("doctor domain", () => {
  test("parses CLI flags", () => {
    expect(parseDoctorArgs(["--version"]).version).toBe(true);
    expect(parseDoctorArgs(["-V"]).version).toBe(true);
    expect(parseDoctorArgs(["--fix-dry"])).toEqual({
      version: false,
      help: false,
      skipPlatformScan: false,
      intelligenceOnly: false,
      fix: true,
      fixDry: true,
    });
    expect(parseDoctorArgs(["--intelligence", "--skip-platform-scan"])).toMatchObject({
      intelligenceOnly: true,
      skipPlatformScan: true,
    });
  });

  test("evaluates tmux, node, disk, and terminal checks", () => {
    expect(evaluateTmuxVersion("tmux 3.4").status).toBe("pass");
    expect(evaluateTmuxVersion("tmux 3.2a").status).toBe("warn");
    expect(evaluateNodeVersion("v20.10.0").status).toBe("pass");
    expect(evaluateNodeVersion("v18.19.0").status).toBe("warn");
    expect(evaluateDiskSpaceGb(10).status).toBe("pass");
    expect(evaluateDiskSpaceGb(2).status).toBe("warn");
    expect(evaluateDiskSpaceGb(0).status).toBe("fail");
    expect(evaluateTerm("xterm-256color").status).toBe("pass");
    expect(evaluateTerm("").status).toBe("warn");
    expect(evaluateTerminalProgram("iTerm2").status).toBe("pass");
    expect(evaluateTerminalProgram("Apple_Terminal").status).toBe("warn");
  });

  test("parses repo URLs, configs, heartbeats, and default templates", () => {
    expect(parseGitHubOwnerRepo("git@github.com:sethdford/shipwright.git")).toEqual({
      owner: "sethdford",
      repo: "shipwright",
    });
    expect(parseDaemonIntelligence(DEFAULT_DAEMON_CONFIG_JSON)).toEqual({
      intel: "auto",
      composer: "auto",
    });
    expect(() => JSON.parse(DEFAULT_SETTINGS_JSON)).not.toThrow();
    expect(() => JSON.parse(DEFAULT_BUDGET_JSON)).not.toThrow();
    expect(parseAdaptiveSamples('{"models":[{"samples":4},{"samples":6}]}')).toBe(10);
    expect(parseTrackerConfig('{"provider":"linear","linear":{"api_key":"k"}}')?.provider).toBe(
      "linear",
    );
    expect(
      parseHeartbeatCounts(
        ['{"updated_at":"2026-12-18T12:00:00Z"}', '{"updated_at":"2026-12-18T11:50:00Z"}'],
        Math.floor(Date.parse("2026-12-18T12:00:30Z") / 1000),
      ),
    ).toEqual({ active: 1, stale: 1 });
    expect(renderDoctorSummary({ pass: 5, warn: 0, fail: 0 }).join("\n")).toContain(
      "Everything looks good!",
    );
  });
});

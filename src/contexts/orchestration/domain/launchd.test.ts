import { describe, expect, test } from "bun:test";
import {
  detectSupervisorOs,
  parseLaunchdArgs,
  renderLaunchdHelp,
  renderPlist,
  renderSystemdUnit,
} from "./launchd";

describe("launchd domain", () => {
  test("detectSupervisorOs prefers OSTYPE and falls back to platform", () => {
    expect(detectSupervisorOs("darwin19.6.0", "linux")).toBe("macos");
    expect(detectSupervisorOs("linux-gnu", "darwin")).toBe("linux");
    expect(detectSupervisorOs("freebsd", "linux")).toBe("unknown");
    expect(detectSupervisorOs(undefined, "darwin")).toBe("macos");
    expect(detectSupervisorOs("", "linux")).toBe("linux");
    expect(detectSupervisorOs(undefined, "win32")).toBe("unknown");
  });

  test("parseLaunchdArgs parses all subcommands and defaults", () => {
    expect(parseLaunchdArgs([])).toEqual({ kind: "help" });
    expect(parseLaunchdArgs(["install"])).toEqual({ kind: "install" });
    expect(parseLaunchdArgs(["uninstall"])).toEqual({ kind: "uninstall" });
    expect(parseLaunchdArgs(["status"])).toEqual({ kind: "status" });
    expect(parseLaunchdArgs(["logs"])).toEqual({
      kind: "logs",
      service: "shipwright-daemon.service",
    });
    expect(parseLaunchdArgs(["logs", "shipwright-dashboard.service"])).toEqual({
      kind: "logs",
      service: "shipwright-dashboard.service",
    });
    expect(parseLaunchdArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseLaunchdArgs(["bogus"])).toEqual({ kind: "unknown", raw: "bogus" });
  });

  test("renderPlist generates valid launchd XML with env and logging keys", () => {
    const xml = renderPlist({
      label: "com.shipwright.daemon",
      programArguments: ["/usr/local/bin/sw", "daemon", "start"],
      workingDirectory: "/repo",
      stdoutPath: "/home/u/.shipwright/logs/daemon.stdout.log",
      stderrPath: "/home/u/.shipwright/logs/daemon.stderr.log",
    });
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain("<key>Label</key>");
    expect(xml).toContain("<string>com.shipwright.daemon</string>");
    expect(xml).toContain("<key>KeepAlive</key>");
    expect(xml).toContain("<key>RunAtLoad</key>");
    expect(xml).toContain("<key>WorkingDirectory</key>");
    expect(xml).toContain("<key>StandardOutPath</key>");
    expect(xml).toContain("<key>StandardErrorPath</key>");
    expect(xml).toContain("<key>PATH</key>");
    expect(xml).toContain("<key>HOME</key>");
  });

  test("renderSystemdUnit generates valid unit sections", () => {
    const unit = renderSystemdUnit({
      unitName: "shipwright-daemon",
      description: "Shipwright Daemon",
      execStart: "env -u CLAUDECODE /usr/local/bin/sw daemon start --detach",
    });
    expect(unit).toContain("[Unit]");
    expect(unit).toContain("Description=Shipwright Daemon");
    expect(unit).toContain("ExecStart=env -u CLAUDECODE /usr/local/bin/sw daemon start --detach");
    expect(unit).toContain("SyslogIdentifier=shipwright-daemon");
    expect(unit).toContain("[Install]");
  });

  test("renderLaunchdHelp includes version, platform, and commands", () => {
    const help = renderLaunchdHelp("4.1.0", "linux");
    expect(help).toContain("v4.1.0");
    expect(help).toContain("PLATFORM: linux");
    expect(help).toContain("USAGE");
    expect(help).toContain("COMMANDS");
    expect(help).toContain("install");
    expect(help).toContain("uninstall");
    expect(help).toContain("status");
  });
});

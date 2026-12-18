import { describe, expect, test } from "bun:test";
import type { SupervisorPort } from "../../contexts/orchestration";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { launchdCommand } from "./launchd";

function makeFakeSupervisor(
  os: "macos" | "linux" | "unknown",
  hasTeamConfig = false,
): {
  port: SupervisorPort;
  files: Map<string, string>;
  calls: string[];
} {
  const files = new Map<string, string>();
  if (hasTeamConfig) files.set("/home/u/.shipwright/team-config.json", "{}");
  const calls: string[] = [];
  const port: SupervisorPort = {
    detectOs: () => ({ os, rawOs: os }),
    paths: () => ({
      home: "/home/u",
      repoDir: "/repo",
      plistDir: "/home/u/Library/LaunchAgents",
      systemdUserDir: "/home/u/.config/systemd/user",
      logDir: "/home/u/.shipwright/logs",
      teamConfigPath: "/home/u/.shipwright/team-config.json",
    }),
    resolveSwBinary: async () => "/usr/local/bin/sw",
    resolveBunBinary: async () => "/usr/local/bin/bun",
    fileExists: (p) => files.has(p),
    ensureDir: () => {},
    writeServiceFile: (p, c) => {
      files.set(p, c);
    },
    removeFile: (p) => {
      files.delete(p);
    },
    launchctlLoad: async (p) => {
      calls.push(`load:${p}`);
      return true;
    },
    launchctlUnload: async (p) => {
      calls.push(`unload:${p}`);
      return true;
    },
    launchctlList: async () => "com.shipwright.daemon\ncom.shipwright.dashboard\n",
    systemctlUser: async (a) => {
      calls.push(`systemctl:${a.join(" ")}`);
      return true;
    },
    hasJournalctl: async () => false,
    recentJournalLines: async () => [],
    tailJournal: async () => 0,
    tailFileLines: () => [],
    recordEvent: async () => {},
  };
  return { port, files, calls };
}

describe("launchd CLI command", () => {
  test("install, status, and uninstall on macOS manage plists and launchctl", async () => {
    const fake = makeFakeSupervisor("macos", true);
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { supervisor: fake.port });

    expect(await launchdCommand.run(["install"], ctx)).toBe(0);
    expect(fake.files.has("/home/u/Library/LaunchAgents/com.shipwright.daemon.plist")).toBe(true);
    expect(fake.files.has("/home/u/Library/LaunchAgents/com.shipwright.connect.plist")).toBe(true);
    expect(fake.calls.filter((c) => c.startsWith("load:")).length).toBe(3);

    expect(await launchdCommand.run(["status"], ctx)).toBe(0);
    expect(io.outLines.join("\n")).toContain("Daemon service is loaded");

    expect(await launchdCommand.run(["uninstall"], ctx)).toBe(0);
    expect(fake.files.has("/home/u/Library/LaunchAgents/com.shipwright.daemon.plist")).toBe(false);
    expect(fake.calls.filter((c) => c.startsWith("unload:")).length).toBe(3);
  });

  test("linux install creates systemd units and rejects unknown commands", async () => {
    const fake = makeFakeSupervisor("linux", false);
    const io = captureIO();
    const ctx = commandContext(io, undefined, {}, undefined, { supervisor: fake.port });

    expect(await launchdCommand.run(["install"], ctx)).toBe(0);
    expect(fake.files.has("/home/u/.config/systemd/user/shipwright-daemon.service")).toBe(true);
    expect(fake.files.has("/home/u/.config/systemd/user/shipwright-connect.service")).toBe(false);

    expect(await launchdCommand.run(["badcmd"], ctx)).toBe(1);
    expect(io.errLines.join("\n")).toContain("Unknown command: badcmd");
    expect(io.outLines.join("\n")).toContain("USAGE");
  });
});

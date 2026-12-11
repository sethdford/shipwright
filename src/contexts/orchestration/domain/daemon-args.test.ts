import { describe, expect, test } from "bun:test";
import { parseDaemonArgs } from "./daemon-args";

describe("parseDaemonArgs", () => {
  test("defaults to help when called with no args or --help/-h", () => {
    for (const argv of [[], ["--help"], ["-h"], ["help"]]) {
      const r = parseDaemonArgs(argv);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.value.subcommand).toBe("help");
    }
  });

  test("parses start options including --detach, --config, --no-github, --once", () => {
    const r = parseDaemonArgs(["start", "-d", "--config", "/tmp/c.json", "--no-github", "--once"]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.subcommand).toBe("start");
    expect(r.value.detach).toBe(true);
    expect(r.value.configPath).toBe("/tmp/c.json");
    expect(r.value.noGithub).toBe(true);
    expect(r.value.once).toBe(true);
  });

  test("parses metrics --period and --json", () => {
    const r = parseDaemonArgs(["metrics", "--period=30", "--json"]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.subcommand).toBe("metrics");
    expect(r.value.periodDays).toBe(30);
    expect(r.value.json).toBe(true);
  });

  test("parses patrol --dry-run --once --no-github", () => {
    const r = parseDaemonArgs(["patrol", "--dry-run", "--once", "--no-github"]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.subcommand).toBe("patrol");
    expect(r.value.dryRun).toBe(true);
    expect(r.value.once).toBe(true);
    expect(r.value.noGithub).toBe(true);
  });

  test("rejects unknown subcommand and invalid --period", () => {
    expect(parseDaemonArgs(["bogus"]).ok).toBe(false);
    expect(parseDaemonArgs(["metrics", "--period", "0"]).ok).toBe(false);
    expect(parseDaemonArgs(["start", "--config"]).ok).toBe(false);
  });
});

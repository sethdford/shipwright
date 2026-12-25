import {
  type DaemonCliOptions,
  type DaemonPorts,
  DEFAULT_DAEMON_CONFIG,
  daemonSession,
  parseDaemonArgs,
  renderDaemonHelp,
  renderDaemonStatus,
  runDaemonInit,
  runDaemonLogs,
  runDaemonMetrics,
  runDaemonPatrol,
  runDaemonStart,
  runDaemonStatus,
  runDaemonStop,
  runDaemonTriage,
} from "../../contexts/orchestration";
import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";
import type { CliIO, Command, CommandContext } from "../command";

function printResult<T>(
  res: Result<T, AdapterError>,
  io: CliIO,
  onOk: (value: T) => unknown,
): number {
  if (!res.ok) {
    io.err(`✗ ${res.error.message}`);
    return 1;
  }
  onOk(res.value);
  return 0;
}

async function runControlSubcommand(
  opts: DaemonCliOptions,
  ports: DaemonPorts,
  io: CliIO,
): Promise<number> {
  if (opts.subcommand === "init") {
    return printResult(await runDaemonInit(ports, opts.configPath), io, (v) =>
      io.out(v.outcome === "exists" ? `Config already exists: ${v.path}` : `✓ Created ${v.path}`),
    );
  }
  if (opts.subcommand === "status") {
    return printResult(await runDaemonStatus(ports, opts.configPath), io, (v) =>
      io.out(opts.json ? JSON.stringify(v, null, 2) : renderDaemonStatus(v)),
    );
  }
  if (opts.subcommand === "stop") {
    return printResult(await runDaemonStop(ports), io, (v) => io.out(v.message));
  }
  return printResult(await runDaemonLogs(ports, opts.follow, (line) => io.out(line)), io, (v) => {
    if (!v.found) io.out("No daemon log found yet");
  });
}

async function runActiveSubcommand(
  opts: DaemonCliOptions,
  ports: DaemonPorts,
  io: CliIO,
): Promise<number> {
  if (opts.subcommand === "metrics") {
    const res = await runDaemonMetrics(ports, { periodDays: opts.periodDays, json: opts.json });
    return printResult(res, io, (v) => io.out(v.output));
  }
  if (opts.subcommand === "triage") {
    const res = await runDaemonTriage(ports, {
      configPath: opts.configPath,
      noGithub: opts.noGithub,
      json: opts.json,
    });
    return printResult(res, io, (v) => io.out(v.output));
  }
  if (opts.subcommand === "patrol") {
    const res = await runDaemonPatrol(ports, {
      configPath: opts.configPath,
      dryRun: opts.dryRun,
      noGithub: opts.noGithub,
    });
    const code = printResult(res, io, (v) => io.out(v.output));
    const problems = res.ok ? res.value.problems : [];
    for (const problem of problems) io.err(`✗ ${problem}`);
    return problems.length > 0 ? 1 : code;
  }
  const res = await runDaemonStart(ports, {
    configPath: opts.configPath,
    detach: opts.detach,
    noGithub: opts.noGithub,
    once: opts.once,
    onLog: (line) => io.out(line),
  });
  const detached = `Daemon started in detached tmux session: ${daemonSession(ports)}`;
  return printResult(res, io, (v) => v.mode === "detached" && io.out(detached));
}

export const daemonCommand: Command = {
  name: "daemon",
  aliases: ["d"],
  summary: "Autonomous issue-watching pipeline daemon backed by durable WorkQueue & RunJournal",
  usage: "shipwright daemon <start|stop|status|init|logs|metrics|triage|patrol|help> [options]",
  async run(args: readonly string[], ctx: CommandContext): Promise<number> {
    const parsed = parseDaemonArgs(args);
    if (!parsed.ok) {
      ctx.io.err(`✗ ${parsed.error}`);
      ctx.io.err(renderDaemonHelp(ctx.version, DEFAULT_DAEMON_CONFIG.watchLabel));
      return 1;
    }
    const opts = parsed.value;
    if (opts.subcommand === "help") {
      ctx.io.out(renderDaemonHelp(ctx.version, DEFAULT_DAEMON_CONFIG.watchLabel));
      return 0;
    }
    const ports = ctx.daemon(opts.repo);
    const control =
      opts.subcommand === "init" ||
      opts.subcommand === "status" ||
      opts.subcommand === "stop" ||
      opts.subcommand === "logs";
    return control
      ? runControlSubcommand(opts, ports, ctx.io)
      : runActiveSubcommand(opts, ports, ctx.io);
  },
};

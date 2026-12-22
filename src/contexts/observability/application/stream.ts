/** `shipwright stream`: records what the terminals of agent teams show, and shows it again. */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  claudePanes,
  DEFAULT_STREAM_CONFIG,
  isStreamName,
  newLines,
  PANE_FORMAT,
  parseStream,
  renderStream,
  type StreamConfig,
  type StreamLine,
  screenLines,
} from "../domain/stream";

export interface StreamIO {
  out(line: string): void;
  err(line: string): void;
  sleep(ms: number): Promise<void>;
}

const HELP_TEXT = [
  "shipwright stream — Live terminal output streaming for agent teams",
  "",
  "USAGE: shipwright stream <command> [args]",
  "",
  "COMMANDS:",
  "  start [team]               Record the tmux panes of agent teams in the background",
  "  collect [team]             Record them here, until Ctrl-C",
  "  stop                       Stop the stream collector",
  "  list                       List recorded streams",
  "  watch <team>               Follow what the agents of a team show, until Ctrl-C",
  "  replay <team> <agent> [n]  Show the last n lines of an agent (default 50)",
  "  config <key> <value>       Set capture_interval_seconds or max_lines",
  "  help                       Show this help message",
].join("\n");

const TITLE = "Stream collector";

class Streams {
  private readonly dir: string;
  private readonly pidFile: string;
  private readonly configFile: string;

  constructor(readonly ws: WorkspaceStore) {
    this.dir = `${ws.home}/.shipwright/streams`;
    this.pidFile = `${ws.home}/.shipwright/stream.pid`;
    this.configFile = `${ws.home}/.shipwright/stream-config.json`;
  }

  private file(team: string, agent: string): string {
    return `${this.dir}/${team}/${agent}.jsonl`;
  }

  async read(team: string, agent: string): Promise<readonly StreamLine[]> {
    return parseStream((await this.ws.readText(this.file(team, agent))) ?? "");
  }

  async agents(team: string): Promise<readonly string[]> {
    const files = await this.ws.listDir(`${this.dir}/${team}`);
    return files.filter((f) => f.endsWith(".jsonl")).map((f) => f.slice(0, -".jsonl".length));
  }

  teams(): Promise<readonly string[]> {
    return this.ws.listDir(this.dir);
  }

  async config(): Promise<StreamConfig> {
    try {
      const stored = JSON.parse((await this.ws.readText(this.configFile)) ?? "{}");
      return { ...DEFAULT_STREAM_CONFIG, ...stored };
    } catch {
      return DEFAULT_STREAM_CONFIG;
    }
  }

  saveConfig(config: StreamConfig): Promise<void> {
    return this.ws.writeText(this.configFile, `${JSON.stringify(config, null, 2)}\n`);
  }

  /** The process that records, if it still runs. */
  async collector(): Promise<string | undefined> {
    const pid = (await this.ws.readText(this.pidFile))?.trim() ?? "";
    if (!/^\d+$/.test(pid)) return undefined;
    return (await this.ws.run(["kill", "-0", pid])).exitCode === 0 ? pid : undefined;
  }

  setCollector(pid: number): Promise<void> {
    return this.ws.writeText(this.pidFile, `${pid}\n`);
  }

  forgetCollector(): Promise<void> {
    return this.ws.remove(this.pidFile);
  }

  /** Adds what every pane shows now. `undefined` when tmux does not answer. */
  async capture(team?: string): Promise<number | undefined> {
    const listing = await this.ws.run(["tmux", "list-panes", "-a", "-F", PANE_FORMAT]);
    if (listing.exitCode !== 0) return undefined;
    const { max_lines } = await this.config();
    const panes = claudePanes(listing.stdout, team);
    for (const pane of panes) {
      const from = `-${max_lines}`;
      const screen = await this.ws.run(["tmux", "capture-pane", "-p", "-t", pane.id, "-S", from]);
      const known = await this.read(pane.team, pane.agent);
      const timestamp = new Date().toISOString();
      const fresh = newLines(
        known.map((line) => line.content),
        screenLines(screen.stdout),
      ).map((content) => ({ timestamp, content }));
      if (fresh.length === 0) continue;
      const kept = [...known, ...fresh].slice(-max_lines);
      await this.ws.writeText(this.file(pane.team, pane.agent), renderStream(kept));
    }
    return panes.length;
  }
}

type Run = (args: readonly string[], streams: Streams, io: StreamIO) => Promise<number>;

function fail(io: StreamIO, message: string): number {
  io.err(message);
  return 1;
}

const NO_TMUX = "tmux is not running, so there is nothing to stream.";
const badName = (name: string) => `Not a team or agent name: ${name}`;
const show = (io: StreamIO, agent: string, line: StreamLine) =>
  io.out(`[${line.timestamp}] ${agent}: ${line.content}`);

const start: Run = async ([team = ""], streams, io) => {
  if (team && !isStreamName(team)) return fail(io, badName(team));
  const running = await streams.collector();
  if (running) return fail(io, `${TITLE} is already running (PID ${running}).`);
  const panes = await streams.capture(team);
  if (panes === undefined) return fail(io, NO_TMUX);
  const { ws } = streams;
  const cli = `${ws.packageRoot}/src/cli.ts`;
  const entry = (await ws.exists(cli)) ? cli : `${ws.packageRoot}/dist/cli.js`;
  const argv = ["bun", entry, "stream", "collect", ...(team ? [team] : [])];
  const pid = await ws.spawnDetached?.(argv, { logPath: `${ws.home}/.shipwright/stream.log` });
  if (!pid) return fail(io, `${TITLE} could not be started.`);
  await streams.setCollector(pid);
  io.out(`${TITLE} started (PID ${pid}); ${panes} agent pane(s) now.`);
  return 0;
};

const collect: Run = async ([team], streams, io) => {
  while ((await streams.capture(team)) !== undefined) {
    const { capture_interval_seconds } = await streams.config();
    await io.sleep(capture_interval_seconds * 1000);
  }
  return fail(io, NO_TMUX);
};

const stop: Run = async (_args, streams, io) => {
  const pid = await streams.collector();
  await streams.forgetCollector();
  if (!pid) return fail(io, `${TITLE} is not running.`);
  const { exitCode } = await streams.ws.run(["kill", pid]);
  if (exitCode !== 0) return fail(io, `${TITLE} (PID ${pid}) could not be stopped.`);
  io.out(`${TITLE} stopped.`);
  return 0;
};

const list: Run = async (_args, streams, io) => {
  const rows: string[] = [];
  for (const team of await streams.teams()) {
    for (const agent of await streams.agents(team)) {
      const lines = await streams.read(team, agent);
      rows.push(
        `  ${team}/${agent}  ${lines.length} lines, last ${lines.at(-1)?.timestamp ?? "-"}`,
      );
    }
  }
  io.out(rows.length > 0 ? rows.join("\n") : "No streams recorded.");
  return 0;
};

/** Shows what is new every second, for as long as something records. */
const watch: Run = async ([team = ""], streams, io) => {
  if (!isStreamName(team)) return fail(io, badName(team));
  const shown = new Map<string, string>();
  for (;;) {
    const agents = await streams.agents(team);
    if (agents.length === 0) return fail(io, `No stream data for team ${team}`);
    for (const agent of agents) {
      const last = shown.get(agent) ?? "";
      const fresh = (await streams.read(team, agent)).filter((line) => line.timestamp > last);
      for (const line of fresh) show(io, agent, line);
      shown.set(agent, fresh.at(-1)?.timestamp ?? last);
    }
    if (!(await streams.collector())) return fail(io, `${TITLE} is not running; that was all.`);
    await io.sleep(1000);
  }
};

const replay: Run = async ([team = "", agent = "", count = "50"], streams, io) => {
  if (!team || !agent) return fail(io, "Usage: shipwright stream replay <team> <agent> [n]");
  if (!isStreamName(team) || !isStreamName(agent)) return fail(io, badName(`${team}/${agent}`));
  if (!/^[1-9]\d*$/.test(count)) return fail(io, `Not a number of lines: ${count}`);
  const lines = await streams.read(team, agent);
  if (lines.length === 0) return fail(io, `No stream data for ${team}/${agent}`);
  for (const line of lines.slice(-Number(count))) show(io, agent, line);
  return 0;
};

const config: Run = async ([key = "", value = ""], streams, io) => {
  const now = await streams.config();
  if (!key) {
    io.out(JSON.stringify(now, null, 2));
    return 0;
  }
  if (!(key in DEFAULT_STREAM_CONFIG)) return fail(io, `Unknown config key: ${key}`);
  const number = Number(value);
  if (Number.isNaN(number) || number <= 0) return fail(io, `${key} needs a number above 0`);
  await streams.saveConfig({ ...now, [key]: number });
  io.out(`Config updated: ${key} = ${value}`);
  return 0;
};

const COMMANDS: Readonly<Record<string, Run>> = {
  start,
  collect,
  stop,
  list,
  watch,
  replay,
  config,
};

export async function runStream(
  args: readonly string[],
  ws: WorkspaceStore,
  io: StreamIO,
): Promise<number> {
  const [cmd = "help", ...rest] = args;
  if (["help", "--help", "-h"].includes(cmd)) {
    io.out(HELP_TEXT);
    return 0;
  }
  const run = COMMANDS[cmd];
  return run ? run(rest, new Streams(ws), io) : fail(io, `Unknown command: ${cmd}`);
}

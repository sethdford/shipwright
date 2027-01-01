/** Application use case for `shipwright retro`. */
import { pastRuns } from "../../../shared/kernel/past-runs";
import type { RunEvent } from "../../../shared/kernel/run-history";
import {
  analyzeSprintEvents,
  type RetroEvent,
  renderRetroHelp,
  renderRetroHistory,
  renderRetroSummary,
} from "../domain/retro";
import { actionsFrom, renderRunActions } from "../domain/run-actions";
import { ofRepo } from "../domain/run-patterns";
import { findRetroCauses, type RetroRunEvent, renderRetroRuns } from "../domain/run-retro";
import { fileRetroCauses, type RetroFilePorts } from "./retro-file";

export interface RetroStore {
  readEvents(): Promise<readonly RetroEvent[]>;
  listRetroFiles(): Promise<readonly string[]>;
  saveRetroReport(fileName: string, markdown: string): Promise<void>;
  nowIso(): string;
  /** The repository that the command is typed in, as run events name it. */
  repoName?(): Promise<string | undefined>;
}

export interface RetroIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

/** The causes of the last two weeks: older ones were met by an older Shipwright. */
const DAYS = 14;

function daysOf(args: readonly string[]): number | null {
  const at = args.indexOf("--days");
  const days = at < 0 ? DAYS : Number(args[at + 1]);
  return Number.isInteger(days) && days > 0 ? days : null;
}

async function actionsOf(store: RetroStore, days: number): Promise<string> {
  const [all, repo] = await Promise.all([store.readEvents(), store.repoName?.()]);
  const events = (repo ? ofRepo(all as readonly RunEvent[], repo) : all) as readonly RunEvent[];
  const since = Math.floor(Date.parse(store.nowIso()) / 1000) - days * 86_400;
  const past = pastRuns(events).filter((run) => run.endedAt >= since);
  const causes = findRetroCauses(events as readonly RetroRunEvent[], since, true);
  return renderRunActions(actionsFrom(causes, past), past, days);
}

async function retroActions(
  args: readonly string[],
  store: RetroStore,
  io: RetroIO,
): Promise<number> {
  const days = daysOf(args);
  if (days === null) {
    io.err("retro actions: --days takes a whole number above 0");
    return 2;
  }
  return said(io, await actionsOf(store, days));
}

export async function runRetro(
  args: readonly string[],
  store: RetroStore,
  version: string,
  io: RetroIO,
  filer?: () => RetroFilePorts,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(renderRetroHelp());
    return 0;
  }
  if (["--version", "-v", "version"].includes(sub)) return said(io, `shipwright retro v${version}`);
  if (sub === "summary") {
    const analysis = analyzeSprintEvents(await store.readEvents());
    io.out(renderRetroSummary(analysis));
    return 0;
  }
  if (sub === "actions") return retroActions(args, store, io);
  if (sub === "history") {
    io.out(renderRetroHistory(await store.listRetroFiles()));
    return 0;
  }
  if (sub === "runs") return retroRuns(args.slice(1), store, io, filer);
  if (sub === "generate") {
    const analysis = analyzeSprintEvents(await store.readEvents());
    const dateTag = store.nowIso().slice(0, 10);
    const md = `# Sprint Retrospective (${dateTag})\n\n${renderRetroSummary(analysis)}\n\n${await actionsOf(store, DAYS)}\n`;
    await store.saveRetroReport(`retro-${dateTag}.md`, md);
    io.out(`Saved retrospective retro-${dateTag}.md`);
    return 0;
  }
  io.err(`Unknown retro subcommand: ${sub}`);
  return 1;
}

/**
 * `retro runs [--hours N] [--file]`: groups the runs that did not ship by cause. Without `--file`
 * it is a dry run; with it, each fixable cause becomes an issue the pipeline picks up (ADR-0055).
 */
async function retroRuns(
  args: readonly string[],
  store: RetroStore,
  io: RetroIO,
  filer?: () => RetroFilePorts,
): Promise<number> {
  const at = args.indexOf("--hours");
  const hours = at === -1 ? 24 : Number(args[at + 1]);
  if (!Number.isInteger(hours) || hours <= 0) {
    io.err("retro runs: --hours takes a whole number above 0");
    return 2;
  }
  const since = Math.floor(Date.parse(store.nowIso()) / 1000) - hours * 3600;
  const events = (await store.readEvents()) as readonly RetroRunEvent[];
  const causes = findRetroCauses(events, since);
  const filing = args.includes("--file");
  io.out(renderRetroRuns(causes, hours, filing));
  if (!filing) return 0;
  if (!filer) {
    io.err("retro runs --file: no GitHub writer is set up here");
    return 1;
  }
  const lines = await fileRetroCauses(causes, filer());
  for (const line of lines) io.out(`  ${line}`);
  // A cause that could not be filed is an error: the scheduled retro must not look green then.
  const failed = lines.filter((l) => /^not filed \((?!at most|intake cap|another retro)/.test(l));
  if (failed.length === 0) return 0;
  io.err(`retro runs --file: ${failed.length} cause(s) could not be filed`);
  return 1;
}

function said(io: RetroIO, line: string): number {
  io.out(line);
  return 0;
}

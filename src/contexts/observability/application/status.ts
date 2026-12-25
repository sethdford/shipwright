import { issueName } from "../../../shared/kernel/run-signals";
import {
  formatIsoUtcSeconds,
  type StatusJsonReport,
  toDaemonJson,
  toHeartbeatsJson,
  toTeamsJson,
} from "../domain/status";
import { renderStatusHuman } from "../domain/status-render";
import type { WorktreePipelineMeta } from "../domain/status-types";
import type { StatusReader } from "../ports";

export async function collectStatusJson(
  reader: StatusReader,
  version: string,
): Promise<StatusJsonReport> {
  const [
    tmux_windows,
    teams,
    task_lists,
    daemon,
    issue_tracker,
    heartbeats,
    remote_machines,
    devs,
    database,
  ] = await Promise.all([
    reader.listTmuxWindows(),
    reader.listTeams(),
    reader.listTaskLists(),
    reader.readDaemonState(),
    reader.readTrackerConfig(),
    reader.listHeartbeats(),
    reader.listRemoteMachines(),
    reader.readConnectedDevelopers("json"),
    reader.readDatabaseStatus(),
  ]);

  return {
    version,
    timestamp: formatIsoUtcSeconds(reader.now()),
    tmux_windows,
    teams: toTeamsJson(teams),
    task_lists,
    daemon: toDaemonJson(daemon),
    issue_tracker,
    heartbeats: toHeartbeatsJson(heartbeats),
    remote_machines,
    connected_developers: devs.status,
    database,
  };
}

async function loadWorktreeMeta(
  reader: StatusReader,
  daemon: Awaited<ReturnType<StatusReader["readDaemonState"]>>,
): Promise<ReadonlyMap<string, WorktreePipelineMeta>> {
  const worktreeMeta = new Map<string, WorktreePipelineMeta>();
  if (!daemon) return worktreeMeta;
  for (const job of daemon.active_jobs) {
    if (!job.worktree) continue;
    const meta = await reader.readWorktreePipelineState(job.worktree);
    if (meta) worktreeMeta.set(issueName(job), meta);
  }
  return worktreeMeta;
}

export async function collectStatusHuman(reader: StatusReader): Promise<string> {
  const [
    tmuxWindows,
    teams,
    taskLists,
    daemon,
    events,
    tracker,
    heartbeats,
    machines,
    database,
    developers,
  ] = await Promise.all([
    reader.listTmuxWindows(),
    reader.listTeams(),
    reader.listTaskLists(),
    reader.readDaemonState(),
    reader.readRecentEvents(),
    reader.readTrackerConfig(),
    reader.listHeartbeats(),
    reader.listRemoteMachines(),
    reader.readDatabaseStatus(),
    reader.readConnectedDevelopers("human"),
  ]);
  const worktreeMeta = await loadWorktreeMeta(reader, daemon);
  return renderStatusHuman({
    now: reader.now(),
    tmuxWindows,
    teams,
    taskLists,
    daemon,
    worktreeMeta,
    events,
    tracker,
    heartbeats,
    machines,
    database,
    developers,
  });
}

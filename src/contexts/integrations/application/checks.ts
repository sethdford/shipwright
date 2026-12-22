/** Application use case for `shipwright checks`. Pure F2 — depends only on ChecksPort. */
import type { ChecksPort } from "../checks-ports";
import {
  batchAnnotations,
  buildAnnotationsPayload,
  buildCreateCheckRunPayload,
  buildUpdateCheckRunPayload,
  type CheckAnnotation,
  type ChecksCommand,
  renderCheckRunsTable,
  renderChecksHelp,
} from "../domain/checks";

export interface ChecksIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

async function resolveSlug(
  port: ChecksPort,
  io: ChecksIO,
  owner = "",
  repo = "",
): Promise<{ owner: string; repo: string } | null> {
  if (owner && repo) return { owner, repo };
  const detected = await port.detectRepo();
  if (!detected) {
    io.err("✗ Could not detect owner/repo from git remote");
    return null;
  }
  return detected;
}

async function handleList(sha: string, port: ChecksPort, io: ChecksIO): Promise<number> {
  const slug = await resolveSlug(port, io);
  if (!slug) return 1;
  io.out(`▸ Listing check runs for ${sha}...`);
  if (port.isNoGithub()) {
    io.err("⚠ NO_GITHUB is set, so GitHub was not asked");
    return 0;
  }
  const listed = await port.listCheckRuns(slug.owner, slug.repo, sha);
  if (!listed.ok) {
    io.err(`✗ Failed to list check runs for ${sha}: ${listed.error.message}`);
    return 1;
  }
  io.out(renderCheckRunsTable(listed.value));
  return 0;
}

async function handleCreate(
  cmd: Extract<ChecksCommand, { kind: "create" }>,
  port: ChecksPort,
  io: ChecksIO,
): Promise<number> {
  if (!cmd.sha || !cmd.name) {
    io.err("✗ Usage: shipwright checks create <sha> <name>");
    return 1;
  }
  const slug = await resolveSlug(port, io);
  if (!slug) return 1;
  io.out(`▸ Creating check run '${cmd.name}'...`);
  if (port.isNoGithub()) {
    io.err("✗ Failed to create check run");
    return 1;
  }
  const payload = buildCreateCheckRunPayload(
    cmd.sha,
    cmd.name,
    cmd.status,
    port.nowIso(),
    cmd.detailsUrl,
  );
  const hint = `${cmd.sha}:${cmd.name}:${cmd.status}`;
  const created = await port.createCheckRun(slug.owner, slug.repo, payload, hint);
  if (!created.ok || !created.value) {
    io.err(`⚠ Failed to create check run '${cmd.name}'`);
    io.err("✗ Failed to create check run");
    return 1;
  }
  const data = { run_id: created.value, name: cmd.name, status: cmd.status };
  await port.emitEvent("checks.create", data);
  io.out(`✓ Created check run: ${created.value}`);
  return 0;
}

async function handleUpdate(
  cmd: Extract<ChecksCommand, { kind: "update" }>,
  port: ChecksPort,
  io: ChecksIO,
): Promise<number> {
  if (port.isNoGithub() || !cmd.runId) return 0;
  const slug = await resolveSlug(port, io);
  if (!slug) return 1;
  const payload = buildUpdateCheckRunPayload(
    cmd.status,
    port.nowIso(),
    cmd.conclusion,
    cmd.title,
    cmd.summary,
    cmd.text,
  );
  const hint = `${cmd.runId}:${cmd.status}:${cmd.conclusion}`;
  const res = await port.updateCheckRun(slug.owner, slug.repo, cmd.runId, payload, hint);
  if (!res.ok) io.err(`⚠ Failed to update check run ${cmd.runId}`);
  else {
    await port.emitEvent("checks.update", {
      run_id: cmd.runId,
      status: cmd.status,
      conclusion: cmd.conclusion,
    });
  }
  return 0;
}

async function handleAnnotate(
  cmd: Extract<ChecksCommand, { kind: "annotate" }>,
  port: ChecksPort,
  io: ChecksIO,
): Promise<number> {
  if (port.isNoGithub() || !cmd.runId) return 0;
  if (!cmd.annotationsJson) {
    io.err("✗ Usage: shipwright checks annotate <run_id> <annotations_json>");
    return 1;
  }
  const slug = await resolveSlug(port, io);
  if (!slug) return 1;
  let annotations: CheckAnnotation[] = [];
  try {
    const parsed = JSON.parse(cmd.annotationsJson);
    if (Array.isArray(parsed)) annotations = parsed as CheckAnnotation[];
  } catch {
    annotations = [];
  }
  const batches = batchAnnotations(annotations);
  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i];
    if (!batch) continue;
    const res = await port.updateCheckRun(
      slug.owner,
      slug.repo,
      cmd.runId,
      buildAnnotationsPayload(batch),
      `annotate:${cmd.runId}:${i}`,
    );
    if (!res.ok) io.err(`⚠ Failed to add annotations batch at offset ${i * 50}`);
  }
  await port.emitEvent("checks.annotate", { run_id: cmd.runId, count: annotations.length });
  return 0;
}

function parseStagesJson(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}

async function handlePipelineStart(
  cmd: Extract<ChecksCommand, { kind: "pipeline-start" }>,
  port: ChecksPort,
  io: ChecksIO,
): Promise<number> {
  if (port.isNoGithub()) {
    io.out("{}");
    return 0;
  }
  if (!cmd.sha || !cmd.stagesJson) {
    io.err("✗ Usage: shipwright checks pipeline-start <sha> <stages_json>");
    return 1;
  }
  const slug = await resolveSlug(port, io);
  if (!slug) return 1;
  const stages = parseStagesJson(cmd.stagesJson);
  const runIds: Record<string, string> = {};
  for (const stage of stages) {
    const p = buildCreateCheckRunPayload(cmd.sha, `shipwright/${stage}`, "queued", port.nowIso());
    const res = await port.createCheckRun(slug.owner, slug.repo, p, `stage:${cmd.sha}:${stage}`);
    if (res.ok && res.value) runIds[stage] = res.value;
  }
  await port.saveStageRunIds(runIds);
  await port.emitEvent("checks.pipeline_start", { stages: stages.length });
  io.out(JSON.stringify(runIds));
  return 0;
}

async function handleStageUpdate(
  cmd: Extract<ChecksCommand, { kind: "stage-update" }>,
  port: ChecksPort,
  io: ChecksIO,
): Promise<number> {
  if (port.isNoGithub()) return 0;
  const ids = await port.loadStageRunIds();
  const runId = ids[cmd.stageName];
  if (!runId) {
    io.err(`⚠ No check run ID found for stage '${cmd.stageName}'`);
    return 0;
  }
  const slug = await port.detectRepo();
  if (!slug) {
    io.err("⚠ Could not detect owner/repo — skipping stage update");
    return 0;
  }
  const summary = cmd.summary || `Stage ${cmd.stageName}: ${cmd.status}`;
  return handleUpdate(
    {
      kind: "update",
      runId,
      status: cmd.status,
      conclusion: cmd.conclusion,
      title: `Shipwright: ${cmd.stageName}`,
      summary,
      text: "",
    },
    port,
    io,
  );
}

async function handleComplete(
  cmd: Extract<ChecksCommand, { kind: "complete" }>,
  port: ChecksPort,
  io: ChecksIO,
): Promise<number> {
  const summary = cmd.summary || `Stage completed with ${cmd.conclusion}`;
  const code = await handleUpdate(
    {
      kind: "update",
      runId: cmd.runId,
      status: "completed",
      conclusion: cmd.conclusion,
      title: `Shipwright: ${cmd.conclusion}`,
      summary,
      text: "",
    },
    port,
    io,
  );
  if (cmd.runId && code === 0) {
    await port.emitEvent("checks.complete", { run_id: cmd.runId, conclusion: cmd.conclusion });
  }
  return code;
}

export async function runChecks(
  cmd: ChecksCommand,
  port: ChecksPort,
  io: ChecksIO,
  version: string,
): Promise<number> {
  switch (cmd.kind) {
    case "help":
      io.out(renderChecksHelp(version));
      return 0;
    case "list":
      return handleList(cmd.sha, port, io);
    case "create":
      return handleCreate(cmd, port, io);
    case "update":
      return handleUpdate(cmd, port, io);
    case "annotate":
      return handleAnnotate(cmd, port, io);
    case "complete":
      return handleComplete(cmd, port, io);
    case "pipeline-start":
      return handlePipelineStart(cmd, port, io);
    case "stage-update":
      return handleStageUpdate(cmd, port, io);
    case "available": {
      const slug = port.isNoGithub() ? null : await resolveSlug(port, io, cmd.owner, cmd.repo);
      const usable = slug !== null && (await port.checkAvailable(slug.owner, slug.repo));
      if (usable) io.out("✓ The GitHub Checks API answers");
      else io.err("✗ The GitHub Checks API can't be used from here");
      return usable ? 0 : 1;
    }
    case "unknown":
      io.err(`✗ Unknown command: ${cmd.subcommand}`);
      io.out(renderChecksHelp(version));
      return 1;
  }
}

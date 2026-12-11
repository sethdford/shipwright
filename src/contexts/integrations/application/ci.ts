import type { CiPorts } from "../ci-ports";
import {
  analyzeWorkflowYaml,
  extractReferencedSecrets,
  generateWorkflowYaml,
  insertCacheSteps,
  parseCiArgs,
  parseEnabledPipelineStages,
  parseGitRemoteOwnerRepo,
  renderBadgeMarkdown,
  renderCiHelp,
  renderRunnersList,
  renderRunnersRecommend,
  renderWorkflowAnalysis,
  validateWorkflowYaml,
} from "../domain/ci";

export interface CiOutputIO {
  out(text: string): void;
  err(text: string): void;
}

function emitCiEvent(
  ports: CiPorts,
  type: string,
  fields: Readonly<Record<string, string | number>>,
): void {
  const ms = ports.now();
  const iso = new Date(ms).toISOString();
  const epoch = Math.floor(ms / 1000);
  ports.appendEventLine(`${JSON.stringify({ ts: iso, ts_epoch: epoch, type, ...fields })}\n`);
}

function cmdGenerate(rest: readonly string[], ports: CiPorts, io: CiOutputIO): number {
  const cfgPath = ports.fs.resolveCwd(
    rest[0] || ".claude/pipeline-artifacts/composed-pipeline.json",
  );
  const workflowName = rest[1] || "shipwright-generated";
  const raw = ports.fs.readText(cfgPath);
  if (!raw.ok) {
    io.err(
      `✗ Pipeline config not found: ${rest[0] || ".claude/pipeline-artifacts/composed-pipeline.json"}`,
    );
    return 1;
  }
  io.out("▸ Generating GitHub Actions workflow from pipeline config");
  const stages = parseEnabledPipelineStages(raw.value);
  const yaml = generateWorkflowYaml(workflowName, stages);
  const relOut = `.github/workflows/${workflowName}.yml`;
  const wrote = ports.fs.writeText(ports.fs.resolveCwd(relOut), yaml);
  if (!wrote.ok) {
    io.err(`✗ Failed to write workflow: ${wrote.error.message}`);
    return 1;
  }
  io.out(`✓ Generated workflow: ${relOut}`);
  emitCiEvent(ports, "ci_workflow_generated", { workflow: workflowName, stages: stages.length });
  return 0;
}

function cmdMatrix(rest: readonly string[], ports: CiPorts, io: CiOutputIO): number {
  const outArg = rest[0] || ".github/workflows/test-matrix.yml";
  io.out("▸ Generating test matrix configuration");
  const tplPath = ports.fs.join(ports.repoDir, "templates", "ci", "test-matrix.yml");
  const tpl = ports.fs.readText(tplPath);
  if (!tpl.ok) {
    io.err(`✗ Matrix workflow template not found: ${tplPath}`);
    return 1;
  }
  const wrote = ports.fs.writeText(ports.fs.resolveCwd(outArg), tpl.value);
  if (!wrote.ok) {
    io.err(`✗ Failed to write matrix config: ${wrote.error.message}`);
    return 1;
  }
  io.out(`✓ Generated matrix config: ${outArg}`);
  emitCiEvent(ports, "ci_matrix_generated", { os: 2, bash_versions: 4, node_versions: 3 });
  return 0;
}

function cmdCache(rest: readonly string[], ports: CiPorts, io: CiOutputIO): number {
  const wfArg = rest[0] || ".github/workflows/test.yml";
  const wfPath = ports.fs.resolveCwd(wfArg);
  const wf = ports.fs.readText(wfPath);
  if (!wf.ok) {
    io.err(`✗ Workflow file not found: ${wfArg}`);
    return 1;
  }
  io.out("▸ Optimizing caching strategy for workflow");
  const tplPath = ports.fs.join(ports.repoDir, "templates", "ci", "cache-steps.yml");
  const tpl = ports.fs.readText(tplPath);
  if (!tpl.ok) {
    io.err(`✗ Cache steps template not found: ${tplPath}`);
    return 1;
  }
  ports.fs.writeText(wfPath, insertCacheSteps(wf.value, tpl.value));
  io.out(`✓ Optimized caching in: ${wfArg}`);
  emitCiEvent(ports, "ci_cache_optimized", { workflow: ports.fs.basename(wfArg) });
  return 0;
}

function cmdAnalyze(rest: readonly string[], ports: CiPorts, io: CiOutputIO): number {
  const wfArg = rest[0] || ".github/workflows/test.yml";
  const wf = ports.fs.readText(ports.fs.resolveCwd(wfArg));
  if (!wf.ok) {
    io.err(`✗ Workflow file not found: ${wfArg}`);
    return 1;
  }
  io.out("▸ Analyzing workflow efficiency");
  const analysis = analyzeWorkflowYaml(ports.fs.basename(wfArg), wf.value);
  io.out(renderWorkflowAnalysis(analysis));
  emitCiEvent(ports, "ci_workflow_analyzed", {
    jobs: analysis.jobCount,
    steps: analysis.stepCount,
    has_cache: analysis.cacheSteps,
  });
  return 0;
}

function auditSecrets(ports: CiPorts, io: CiOutputIO): number {
  io.out("▸ Auditing required secrets");
  const wfDir = ports.fs.resolveCwd(".github/workflows");
  const contents = ports.fs
    .listWorkflowFiles(wfDir)
    .map((f) => ports.fs.readText(ports.fs.join(wfDir, f)))
    .filter((r) => r.ok)
    .map((r) => r.value);
  const secrets = extractReferencedSecrets(contents);
  io.out(
    secrets.length === 0
      ? "✓ No secrets referenced in workflows"
      : ["", "Required Secrets:", ...secrets.map((s) => `  • ${s}`), ""].join("\n"),
  );
  emitCiEvent(ports, "ci_secrets_audited", { secrets_found: secrets.length });
  return 0;
}

async function cmdSecrets(
  rest: readonly string[],
  ports: CiPorts,
  io: CiOutputIO,
): Promise<number> {
  const action = rest[0] || "audit";
  if (action === "audit") return auditSecrets(ports, io);
  if (action === "check") {
    io.out("▸ Checking secret availability in GitHub");
    const url = await ports.gitRemoteUrl(ports.fs.resolveCwd(rest[1] || "."));
    const parsed = url ? parseGitRemoteOwnerRepo(url) : null;
    if (!parsed) {
      io.err("✗ Could not determine repository owner");
      return 1;
    }
    io.out(`✓ Secrets check would query: ${parsed.owner}`);
    emitCiEvent(ports, "ci_secrets_checked", { owner: parsed.owner });
    return 0;
  }
  if (action === "rotate") {
    io.out("⚠ Secret rotation should be done manually in GitHub repository settings");
    return 0;
  }
  io.err(`✗ Unknown secrets action: ${action}`);
  return 1;
}

function cmdReusable(rest: readonly string[], ports: CiPorts, io: CiOutputIO): number {
  const tplName = rest[0] || "base-test";
  const outDir = rest[1] || ".github/workflows";
  io.out(`▸ Generating reusable workflow template: ${tplName}`);
  const map: Record<string, string> = {
    "base-test": "reusable-base-test.yml",
    deploy: "reusable-deploy.yml",
  };
  const file = map[tplName];
  if (!file) {
    io.err(`✗ Unknown template: ${tplName}`);
    return 1;
  }
  const tplPath = ports.fs.join(ports.repoDir, "templates", "ci", file);
  const tpl = ports.fs.readText(tplPath);
  if (!tpl.ok) {
    io.err(`✗ Reusable workflow template not found: ${tplPath}`);
    return 1;
  }
  const outPath = ports.fs.join(outDir, `${tplName}.yml`);
  ports.fs.writeText(ports.fs.resolveCwd(outPath), tpl.value);
  io.out(`✓ Generated reusable workflow: ${outPath}`);
  emitCiEvent(ports, "ci_reusable_generated", { template: tplName });
  return 0;
}

async function cmdBadges(rest: readonly string[], ports: CiPorts, io: CiOutputIO): Promise<number> {
  const wfName = rest[0] || "test";
  const repoDir = ports.fs.resolveCwd(rest[1] || ".");
  io.out(`▸ Generating status badges for workflow: ${wfName}`);
  const url = await ports.gitRemoteUrl(repoDir);
  const parsed = url ? parseGitRemoteOwnerRepo(url) : null;
  if (!parsed) {
    io.err("✗ Could not determine repository owner/name");
    return 1;
  }
  io.out(
    [
      "",
      "Status Badge Markdown:",
      "",
      renderBadgeMarkdown(wfName, parsed.owner, parsed.repo),
      "",
    ].join("\n"),
  );
  io.out(`✓ Badges generated for ${parsed.owner}/${parsed.repo}`);
  emitCiEvent(ports, "ci_badges_generated", {
    workflow: wfName,
    repo: `${parsed.owner}/${parsed.repo}`,
  });
  return 0;
}

function cmdValidate(rest: readonly string[], ports: CiPorts, io: CiOutputIO): number {
  const wfArg = rest[0] || ".github/workflows/test.yml";
  const wf = ports.fs.readText(ports.fs.resolveCwd(wfArg));
  if (!wf.ok) {
    io.err(`✗ Workflow file not found: ${wfArg}`);
    return 1;
  }
  io.out(`▸ Validating workflow YAML: ${wfArg}`);
  const res = validateWorkflowYaml(wf.value);
  if (!res.valid) {
    io.err(`✗ ${res.reason}`);
    return 1;
  }
  io.out(`✓ ${res.detail}`);
  emitCiEvent(ports, "ci_workflow_validated", { file: ports.fs.basename(wfArg) });
  return 0;
}

function cmdRunners(rest: readonly string[], ports: CiPorts, io: CiOutputIO): number {
  const action = rest[0] || "list";
  if (action === "list") {
    io.out(renderRunnersList());
    emitCiEvent(ports, "ci_runners_listed", {});
    return 0;
  }
  if (action === "recommend") {
    io.out(renderRunnersRecommend());
    emitCiEvent(ports, "ci_runners_recommended", {});
    return 0;
  }
  io.err(`✗ Unknown runners action: ${action}`);
  return 1;
}

export async function runCiCommand(
  args: readonly string[],
  ports: CiPorts,
  io: CiOutputIO,
): Promise<number> {
  const opts = parseCiArgs(args);
  if (opts.subcommand === "help") {
    io.out(renderCiHelp());
    return 0;
  }
  if (opts.subcommand === "version") {
    io.out(`shipwright ci v${ports.version}`);
    return 0;
  }
  if (opts.subcommand === "generate") return cmdGenerate(opts.rest, ports, io);
  if (opts.subcommand === "matrix") return cmdMatrix(opts.rest, ports, io);
  if (opts.subcommand === "cache") return cmdCache(opts.rest, ports, io);
  if (opts.subcommand === "analyze") return cmdAnalyze(opts.rest, ports, io);
  if (opts.subcommand === "secrets") return cmdSecrets(opts.rest, ports, io);
  if (opts.subcommand === "reusable") return cmdReusable(opts.rest, ports, io);
  if (opts.subcommand === "badges") return cmdBadges(opts.rest, ports, io);
  if (opts.subcommand === "validate") return cmdValidate(opts.rest, ports, io);
  if (opts.subcommand === "runners") return cmdRunners(opts.rest, ports, io);
  io.err(`✗ Unknown command: ${opts.rawSubcommand}`);
  io.out(renderCiHelp());
  return 1;
}

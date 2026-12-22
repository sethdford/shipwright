import type { CiWorkflowPort } from "../ci-ports";
import {
  analyzeWorkflowYaml,
  injectCacheSteps,
  parseCiArgs,
  parseRemoteOwnerRepo,
  renderBadgeMarkdown,
  renderCiHelp,
  renderRunnersOutput,
  renderWorkflowAnalysis,
  scanWorkflowSecrets,
  validateWorkflowYaml,
} from "../domain/ci";
import { generatePipelineWorkflowYaml } from "../domain/ci-workflow";

export interface CiRunOutcome {
  readonly exitCode: number;
  readonly stdout: readonly string[];
  readonly stderr: readonly string[];
}

const baseName = (p: string): string => p.split("/").pop() ?? p;

const okOut = (lines: string[]): CiRunOutcome => ({ exitCode: 0, stdout: lines, stderr: [] });
const failOut = (msg: string, out: string[] = []): CiRunOutcome => ({
  exitCode: 1,
  stdout: out,
  stderr: [`✗ ${msg}`],
});

async function handleGenerate(
  port: CiWorkflowPort,
  configPath: string,
  workflowName: string,
  version: string,
): Promise<CiRunOutcome> {
  const cfg = await port.readFile(configPath);
  if (!cfg.ok) return failOut(`Pipeline config not found: ${configPath}`);
  const outPath = `.github/workflows/${workflowName}.yml`;
  const tpl = await port.readTemplate("ci/pipeline.yml");
  if (!tpl.ok) return failOut("Workflow template not found: templates/ci/pipeline.yml");
  const workflow = { workflowName, version, template: tpl.value };
  const made = generatePipelineWorkflowYaml(cfg.value, workflow);
  if (!made) return failOut(`${configPath} is not a pipeline template with a name and stages`);
  const { yaml, stageCount } = made;
  const w = await port.writeFile(outPath, yaml);
  if (!w.ok) return failOut(w.error.message);
  await port.recordEvent("ci_workflow_generated", { workflow: workflowName, stages: stageCount });
  return okOut([
    "▸ Generating GitHub Actions workflow from pipeline config",
    `✓ Generated workflow: ${outPath}`,
    "  Add CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY to the repository's secrets, commit the file,",
    "  and label an issue `shipwright`.",
  ]);
}

async function handleMatrix(port: CiWorkflowPort, outputPath: string): Promise<CiRunOutcome> {
  const tpl = await port.readTemplate("ci/test-matrix.yml");
  if (!tpl.ok) return failOut(`Matrix workflow template not found: templates/ci/test-matrix.yml`);
  const w = await port.writeFile(outputPath, tpl.value);
  if (!w.ok) return failOut(w.error.message);
  await port.recordEvent("ci_matrix_generated", { os: 2, bash_versions: 4, node_versions: 3 });
  return okOut([
    "▸ Generating test matrix configuration",
    `✓ Generated matrix config: ${outputPath}`,
  ]);
}

async function handleCache(port: CiWorkflowPort, workflowPath: string): Promise<CiRunOutcome> {
  const wf = await port.readFile(workflowPath);
  if (!wf.ok) return failOut(`Workflow file not found: ${workflowPath}`);
  const tpl = await port.readTemplate("ci/cache-steps.yml");
  if (!tpl.ok) return failOut("Cache steps template not found: templates/ci/cache-steps.yml");
  const w = await port.writeFile(workflowPath, injectCacheSteps(wf.value, tpl.value));
  if (!w.ok) return failOut(w.error.message);
  await port.recordEvent("ci_cache_optimized", { workflow: baseName(workflowPath) });
  return okOut([
    "▸ Optimizing caching strategy for workflow",
    `✓ Optimized caching in: ${workflowPath}`,
  ]);
}

async function handleAnalyze(port: CiWorkflowPort, workflowPath: string): Promise<CiRunOutcome> {
  const wf = await port.readFile(workflowPath);
  if (!wf.ok) return failOut(`Workflow file not found: ${workflowPath}`);
  const analysis = analyzeWorkflowYaml(baseName(workflowPath), wf.value);
  await port.recordEvent("ci_workflow_analyzed", {
    jobs: analysis.jobCount,
    steps: analysis.stepCount,
    has_cache: analysis.cacheSteps,
  });
  return okOut(["▸ Analyzing workflow efficiency", renderWorkflowAnalysis(analysis)]);
}

async function handleSecrets(
  port: CiWorkflowPort,
  action: string,
  repo: string,
): Promise<CiRunOutcome> {
  if (action === "audit") {
    const contents = await port.listWorkflowContents(".github/workflows");
    const secrets = scanWorkflowSecrets(contents);
    await port.recordEvent("ci_secrets_audited", { secrets_found: secrets.length });
    if (secrets.length === 0) {
      return okOut(["▸ Auditing required secrets", "✓ No secrets referenced in workflows"]);
    }
    return okOut([
      "▸ Auditing required secrets",
      "",
      "Required Secrets:",
      ...secrets.map((s) => `  • ${s}`),
      "",
    ]);
  }
  if (action === "check") {
    const remote = await port.getRemoteUrl(repo);
    const parsed = remote ? parseRemoteOwnerRepo(remote) : null;
    if (!parsed) return failOut("Could not determine repository owner");
    await port.recordEvent("ci_secrets_checked", { owner: parsed.owner });
    return okOut([
      "▸ Checking secret availability in GitHub",
      `✓ Secrets check would query: ${parsed.owner}`,
    ]);
  }
  if (action === "rotate") {
    const remote = await port.getRemoteUrl(repo);
    const owner = (remote ? parseRemoteOwnerRepo(remote)?.owner : null) ?? "<owner>";
    return okOut([
      "⚠ Secret rotation should be done manually in GitHub repository settings",
      `▸ Visit: https://github.com/${owner}/settings/secrets/actions`,
    ]);
  }
  return failOut(`Unknown secrets action: ${action}`);
}

function relFor(templateName: string) {
  if (templateName === "base-test") return "ci/reusable-base-test.yml";
  if (templateName === "deploy") return "ci/reusable-deploy.yml";
  return null;
}

async function handleReusable(
  port: CiWorkflowPort,
  templateName: string,
  outputDir: string,
): Promise<CiRunOutcome> {
  const rel = relFor(templateName);
  if (!rel) return failOut(`Unknown template: ${templateName}`);
  const tpl = await port.readTemplate(rel);
  if (!tpl.ok) return failOut(`Reusable workflow template not found: templates/${rel}`);
  const outPath = `${outputDir}/${templateName}.yml`;
  const w = await port.writeFile(outPath, tpl.value);
  if (!w.ok) return failOut(w.error.message);
  await port.recordEvent("ci_reusable_generated", { template: templateName });
  return okOut([
    `▸ Generating reusable workflow template: ${templateName}`,
    `✓ Generated reusable workflow: ${outPath}`,
  ]);
}

async function handleBadges(
  port: CiWorkflowPort,
  workflowName: string,
  repo: string,
): Promise<CiRunOutcome> {
  const remote = await port.getRemoteUrl(repo);
  const parsed = remote ? parseRemoteOwnerRepo(remote) : null;
  if (!parsed) return failOut("Could not determine repository owner/name");
  await port.recordEvent("ci_badges_generated", {
    workflow: workflowName,
    repo: `${parsed.owner}/${parsed.repo}`,
  });
  return okOut([
    `▸ Generating status badges for workflow: ${workflowName}`,
    renderBadgeMarkdown(workflowName, parsed.owner, parsed.repo),
  ]);
}

async function handleValidate(port: CiWorkflowPort, workflowPath: string): Promise<CiRunOutcome> {
  const wf = await port.readFile(workflowPath);
  if (!wf.ok) return failOut(`Workflow file not found: ${workflowPath}`);
  const res = validateWorkflowYaml(wf.value);
  if (!res.ok) return failOut(res.message, [`▸ Validating workflow YAML: ${workflowPath}`]);
  await port.recordEvent("ci_workflow_validated", { file: baseName(workflowPath) });
  return okOut([`▸ Validating workflow YAML: ${workflowPath}`, `✓ ${res.message}`]);
}

async function handleRunners(port: CiWorkflowPort, action: string): Promise<CiRunOutcome> {
  if (action !== "list" && action !== "recommend") {
    return failOut(`Unknown runners action: ${action}`);
  }
  await port.recordEvent(action === "list" ? "ci_runners_listed" : "ci_runners_recommended", {});
  return okOut([renderRunnersOutput(action)]);
}

/** Runs `shipwright ci` subcommands cleanly through `CiWorkflowPort`. */
export async function runCi(
  args: readonly string[],
  port: CiWorkflowPort,
  version: string,
): Promise<CiRunOutcome> {
  const cmd = parseCiArgs(args);
  if (cmd.kind === "help") return okOut([renderCiHelp()]);
  if (cmd.kind === "version") return okOut([`shipwright ci v${version}`]);
  if (cmd.kind === "generate")
    return handleGenerate(port, cmd.configPath, cmd.workflowName, version);
  if (cmd.kind === "matrix") return handleMatrix(port, cmd.outputPath);
  if (cmd.kind === "cache") return handleCache(port, cmd.workflowPath);
  if (cmd.kind === "analyze") return handleAnalyze(port, cmd.workflowPath);
  if (cmd.kind === "secrets") return handleSecrets(port, cmd.action, cmd.repo);
  if (cmd.kind === "reusable") return handleReusable(port, cmd.templateName, cmd.outputDir);
  if (cmd.kind === "badges") return handleBadges(port, cmd.workflowName, cmd.repo);
  if (cmd.kind === "validate") return handleValidate(port, cmd.workflowPath);
  if (cmd.kind === "runners") return handleRunners(port, cmd.action);
  return failOut(`Unknown command: ${cmd.name}`, ["", renderCiHelp()]);
}

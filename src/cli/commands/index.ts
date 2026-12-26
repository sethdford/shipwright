import type { Command } from "../command";
import { a2aCommand } from "./a2a";
import { acceptanceCommand } from "./acceptance";
import { activityCommand } from "./activity";
import { agentCardCommand } from "./agent-card";
import { architectureCommand } from "./architecture";
import { authCommand } from "./auth";
import { benchCommand } from "./bench";
import { boundaryCommand } from "./boundary";
import { breakerCommand } from "./breaker";
import { budgetCommand } from "./budget";
import { campaignCommand } from "./campaign";
import { canaryCommand } from "./canary";
import { capabilitiesCommand } from "./capabilities";
import { changelogCommand } from "./changelog";
import { checkpointCommand } from "./checkpoint";
import { checksCommand } from "./checks";
import { ciCommand } from "./ci";
import { cleanupCommand } from "./cleanup";
import { connectCommand } from "./connect";
import { contextCommand } from "./context";
import { costCommand } from "./cost";
import { daemonCommand } from "./daemon";
import { dashboardCommand } from "./dashboard";
import { dbCommand } from "./db";
import { decideCommand } from "./decide";
import { decomposeCommand } from "./decompose";
import { demoCommand } from "./demo";
import { deployCommand } from "./deploy";
import { diffVerifyCommand } from "./diff-verify";
import { discoveryCommand } from "./discovery";
import { docsCommand } from "./docs";
import { doctorCommand } from "./doctor";
import { doraCommand } from "./dora";
import { envCommand } from "./env";
import { escalateCommand } from "./escalate";
import { evalCommand } from "./eval";
import { evidenceCommand } from "./evidence";
import { evolveHarnessCommand } from "./evolve-harness";
import { exceptionCommand } from "./exception";
import { failureCommand } from "./failure";
import { feedbackCommand } from "./feedback";
import { fixCommand } from "./fix";
import { fleetCommand } from "./fleet";
import { fuzzCommand } from "./fuzz";
import { gatesCommand } from "./gates";
import { githubCommand } from "./github";
import { githubAppCommand } from "./github-app";
import { governanceCommand } from "./governance";
import { guardCommand } from "./guard";
import { harnessCommand } from "./harness";
import { heartbeatCommand } from "./heartbeat";
import { helloCommand } from "./hello";
import { hygieneCommand } from "./hygiene";
import { immuneCommand } from "./immune";
import { initCommand } from "./init";
import { instrumentCommand } from "./instrument";
import { intakeCommand } from "./intake";
import { intelligenceCommand } from "./intelligence";
import { launchdCommand } from "./launchd";
import { leadCommand } from "./lead";
import { ledgerCommand } from "./ledger";
import { logsCommand } from "./logs";
import { loopCommand } from "./loop";
import { mcpServerCommand } from "./mcp-server";
import { memoryCommand } from "./memory";
import { mergeTrainCommand } from "./merge-train";
import { missionControlCommand } from "./mission-control";
import { modelRouteCommand } from "./model-route";
import { moonshotsCommand } from "./moonshots";
import { mutateCommand } from "./mutate";
import { optimizeCommand } from "./optimize";
import { otelCommand } from "./otel";
import { otelCompileCommand } from "./otel-compile";
import { oversightCommand } from "./oversight";
import { pauseCommand, pausedCommand, resumeCommand } from "./pause";
import { pccCommand } from "./pcc";
import { pipelineCommand } from "./pipeline";
import { pipelineComposerCommand } from "./pipeline-composer";
import { pmCommand } from "./pm";
import { prCommand } from "./pr";
import { predictCommand } from "./predict";
import { prepCommand } from "./prep";
import { progressCommand } from "./progress";
import { proofCommand } from "./proof";
import { proveCommand } from "./prove";
import { psCommand } from "./ps";
import { publicDashboardCommand } from "./public-dashboard";
import { reaperCommand } from "./reaper";
import { recruitCommand } from "./recruit";
import { redteamCommand } from "./redteam";
import { regressionCommand } from "./regression";
import { releaseCommand } from "./release";
import { remoteCommand } from "./remote";
import { replayCommand } from "./replay";
import { repomodelCommand } from "./repomodel";
import { retroCommand } from "./retro";
import { reviewRerunCommand } from "./review-rerun";
import { roiCommand } from "./roi";
import { routeCommand } from "./route";
import { rulesCommand } from "./rules";
import { satisfixCommand } from "./satisfix";
import { scorecardCommand } from "./scorecard";
import { selfPlayCommand } from "./self-play";
import { sessionCommand } from "./session";
import { setupCommand } from "./setup";
import { shadowCommand } from "./shadow";
import { specCommand } from "./spec";
import { specCheckCommand } from "./spec-check";
import { sreCommand } from "./sre";
import { stallDetectorCommand } from "./stall-detector";
import { statusCommand } from "./status";
import { stewardCommand } from "./steward";
import { strategicCommand } from "./strategic";
import { streamCommand } from "./stream";
import { testgenCommand } from "./testgen";
import { tournamentCommand } from "./tournament";
import { traceCommand } from "./trace";
import { trackerCommand } from "./tracker";
import { triageCommand } from "./triage";
import { trustCommand } from "./trust";
import { twinCommand } from "./twin";
import { upgradeCommand } from "./upgrade";
import { v16EnterpriseCommands } from "./v16-enterprise";
import { v17FrontierCommands } from "./v17-frontier";
import { v18FrontierCommands } from "./v18-frontier";
import { verifyCommand } from "./verify";
import { vitalsCommand } from "./vitals";
import { webhookCommand } from "./webhook";
import { worktreeCommand } from "./worktree";

export const commands: readonly Command[] = [
  helloCommand,
  breakerCommand,
  pauseCommand,
  resumeCommand,
  pausedCommand,
  budgetCommand,
  costCommand,
  intakeCommand,
  gatesCommand,
  failureCommand,
  scorecardCommand,
  evalCommand,
  evidenceCommand,
  verifyCommand,
  proofCommand,
  governanceCommand,
  tournamentCommand,
  acceptanceCommand,
  repomodelCommand,
  routeCommand,
  benchCommand,
  stewardCommand,
  envCommand,
  worktreeCommand,
  logsCommand,
  statusCommand,
  vitalsCommand,
  doraCommand,
  activityCommand,
  psCommand,
  daemonCommand,
  launchdCommand,
  remoteCommand,
  fixCommand,
  fleetCommand,
  loopCommand,
  pipelineCommand,
  decomposeCommand,
  memoryCommand,
  triageCommand,
  ciCommand,
  checksCommand,
  prCommand,
  contextCommand,
  reaperCommand,
  connectCommand,
  doctorCommand,
  mutateCommand,
  specCheckCommand,
  diffVerifyCommand,
  roiCommand,
  agentCardCommand,
  cleanupCommand,
  reviewRerunCommand,
  regressionCommand,
  architectureCommand,
  trustCommand,
  redteamCommand,
  evolveHarnessCommand,
  otelCompileCommand,
  traceCommand,
  otelCommand,
  retroCommand,
  optimizeCommand,
  hygieneCommand,
  testgenCommand,
  oversightCommand,
  modelRouteCommand,
  mcpServerCommand,
  authCommand,
  githubAppCommand,
  streamCommand,
  missionControlCommand,
  publicDashboardCommand,
  replayCommand,
  instrumentCommand,
  dashboardCommand,
  stallDetectorCommand,
  feedbackCommand,
  prepCommand,
  a2aCommand,
  proveCommand,
  sreCommand,
  leadCommand,
  immuneCommand,
  mergeTrainCommand,
  twinCommand,
  guardCommand,
  escalateCommand,
  selfPlayCommand,
  heartbeatCommand,
  checkpointCommand,
  changelogCommand,
  releaseCommand,
  setupCommand,
  upgradeCommand,
  docsCommand,
  initCommand,
  dbCommand,
  pipelineComposerCommand,
  recruitCommand,
  sessionCommand,
  webhookCommand,
  trackerCommand,
  deployCommand,
  githubCommand,
  discoveryCommand,
  pmCommand,
  strategicCommand,
  decideCommand,
  predictCommand,
  intelligenceCommand,
  demoCommand,
  specCommand,
  satisfixCommand,
  exceptionCommand,
  shadowCommand,
  pccCommand,
  canaryCommand,
  boundaryCommand,
  campaignCommand,
  fuzzCommand,
  harnessCommand,
  capabilitiesCommand,
  progressCommand,
  ledgerCommand,
  rulesCommand,
  ...v16EnterpriseCommands,
  ...v17FrontierCommands,
  ...v18FrontierCommands,
  moonshotsCommand,
];

export function findCommand(
  name: string,
  registry: readonly Command[] = commands,
): Command | undefined {
  return registry.find((c) => c.name === name || c.aliases.includes(name));
}

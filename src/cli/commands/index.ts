import type { Command } from "../command";
import { a2aCommand } from "./a2a";
import { acceptanceCommand } from "./acceptance";
import { agentCardCommand } from "./agent-card";
import { authCommand } from "./auth";
import { benchCommand } from "./bench";
import { breakerCommand } from "./breaker";
import { budgetCommand } from "./budget";
import { capabilitiesCommand } from "./capabilities";
import { checkpointCommand } from "./checkpoint";
import { cleanupCommand } from "./cleanup";
import { connectCommand } from "./connect";
import { costCommand } from "./cost";
import { daemonCommand } from "./daemon";
import { dashboardCommand } from "./dashboard";
import { dbCommand } from "./db";
import { decomposeCommand } from "./decompose";
import { demoCommand } from "./demo";
import { docsCommand } from "./docs";
import { doctorCommand } from "./doctor";
import { doraCommand } from "./dora";
import { envCommand } from "./env";
import { evalCommand } from "./eval";
import { failureCommand } from "./failure";
import { fixCommand } from "./fix";
import { fleetCommand } from "./fleet";
import { gatesCommand } from "./gates";
import { githubAppCommand } from "./github-app";
import { governanceCommand } from "./governance";
import { heartbeatCommand } from "./heartbeat";
import { hygieneCommand } from "./hygiene";
import { initCommand } from "./init";
import { intakeCommand } from "./intake";
import { launchdCommand } from "./launchd";
import { ledgerCommand } from "./ledger";
import { logsCommand } from "./logs";
import { loopCommand } from "./loop";
import { mcpServerCommand } from "./mcp-server";
import { memoryCommand } from "./memory";
import { modelRouteCommand } from "./model-route";
import { mutateCommand } from "./mutate";
import { optimizeCommand } from "./optimize";
import { pauseCommand, pausedCommand, resumeCommand } from "./pause";
import { pipelineCommand } from "./pipeline";
import { prCommand } from "./pr";
import { predictCommand } from "./predict";
import { prepCommand } from "./prep";
import { proofCommand } from "./proof";
import { proveCommand } from "./prove";
import { psCommand } from "./ps";
import { redteamCommand } from "./redteam";
import { regressionCommand } from "./regression";
import { releaseCommand } from "./release";
import { remoteCommand } from "./remote";
import { replayCommand } from "./replay";
import { retroCommand } from "./retro";
import { reviewRerunCommand } from "./review-rerun";
import { routeCommand } from "./route";
import { scorecardCommand } from "./scorecard";
import { sessionCommand } from "./session";
import { setupCommand } from "./setup";
import { specCheckCommand } from "./spec-check";
import { statusCommand } from "./status";
import { strategicCommand } from "./strategic";
import { tournamentCommand } from "./tournament";
import { trustCommand } from "./trust";
import { upgradeCommand } from "./upgrade";
import { vitalsCommand } from "./vitals";
import { webhookCommand } from "./webhook";
import { worktreeCommand } from "./worktree";

export const commands: readonly Command[] = [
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
  proofCommand,
  governanceCommand,
  tournamentCommand,
  acceptanceCommand,
  routeCommand,
  benchCommand,
  envCommand,
  worktreeCommand,
  logsCommand,
  statusCommand,
  vitalsCommand,
  doraCommand,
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
  prCommand,
  connectCommand,
  doctorCommand,
  mutateCommand,
  specCheckCommand,
  agentCardCommand,
  cleanupCommand,
  reviewRerunCommand,
  regressionCommand,
  trustCommand,
  redteamCommand,
  retroCommand,
  optimizeCommand,
  hygieneCommand,
  modelRouteCommand,
  mcpServerCommand,
  authCommand,
  githubAppCommand,
  replayCommand,
  dashboardCommand,
  prepCommand,
  a2aCommand,
  proveCommand,
  heartbeatCommand,
  checkpointCommand,
  releaseCommand,
  setupCommand,
  upgradeCommand,
  docsCommand,
  initCommand,
  dbCommand,
  sessionCommand,
  webhookCommand,
  strategicCommand,
  predictCommand,
  demoCommand,
  capabilitiesCommand,
  ledgerCommand,
];

export function findCommand(
  name: string,
  registry: readonly Command[] = commands,
): Command | undefined {
  return registry.find((c) => c.name === name || c.aliases.includes(name));
}

import type { Command } from "../command";
import { acceptanceCommand } from "./acceptance";
import { benchCommand } from "./bench";
import { breakerCommand } from "./breaker";
import { budgetCommand } from "./budget";
import { ciCommand } from "./ci";
import { contextCommand } from "./context";
import { daemonCommand } from "./daemon";
import { envCommand } from "./env";
import { evalCommand } from "./eval";
import { failureCommand } from "./failure";
import { fixCommand } from "./fix";
import { fleetCommand } from "./fleet";
import { gatesCommand } from "./gates";
import { governanceCommand } from "./governance";
import { helloCommand } from "./hello";
import { intakeCommand } from "./intake";
import { logsCommand } from "./logs";
import { loopCommand } from "./loop";
import { pauseCommand, pausedCommand, resumeCommand } from "./pause";
import { pipelineCommand } from "./pipeline";
import { prCommand } from "./pr";
import { proofCommand } from "./proof";
import { repomodelCommand } from "./repomodel";
import { routeCommand } from "./route";
import { scorecardCommand } from "./scorecard";
import { statusCommand } from "./status";
import { stewardCommand } from "./steward";
import { tournamentCommand } from "./tournament";
import { verifyCommand } from "./verify";
import { vitalsCommand } from "./vitals";
import { worktreeCommand } from "./worktree";

export const commands: readonly Command[] = [
  helloCommand,
  breakerCommand,
  pauseCommand,
  resumeCommand,
  pausedCommand,
  budgetCommand,
  intakeCommand,
  gatesCommand,
  failureCommand,
  scorecardCommand,
  evalCommand,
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
  daemonCommand,
  loopCommand,
  pipelineCommand,
  fixCommand,
  fleetCommand,
  prCommand,
  ciCommand,
  contextCommand,
];

export function findCommand(
  name: string,
  registry: readonly Command[] = commands,
): Command | undefined {
  return registry.find((c) => c.name === name || c.aliases.includes(name));
}

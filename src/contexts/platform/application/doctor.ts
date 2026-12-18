/** Application entry point for `shipwright doctor`. */
import type { DoctorIO, DoctorPort } from "../doctor-ports";
import { parseDoctorArgs, renderDoctorSummary } from "../domain/doctor";
import { renderDoctorHelp } from "../domain/doctor-templates";
import {
  checkAgentTeams,
  checkInstalledFiles,
  checkPathAndPane,
  checkPrerequisites,
  DoctorReporter,
} from "./doctor-checks";
import {
  checkDatabase,
  checkEnvAndTerminal,
  checkGithubAndDashboard,
  checkIntelligence,
  checkPlatformHealth,
  checkRemoteAndTeam,
  checkTrackerAndHeartbeats,
} from "./doctor-checks-ext";
import { runDoctorAutoFix } from "./doctor-fix";

async function runAllChecks(
  port: DoctorPort,
  rep: DoctorReporter,
  skipPlatformScan: boolean,
): Promise<void> {
  await checkPrerequisites(port, rep);
  checkInstalledFiles(port, rep);
  await checkAgentTeams(port, rep);
  checkPathAndPane(port, rep);
  await checkEnvAndTerminal(port, rep);
  checkTrackerAndHeartbeats(port, rep);
  checkRemoteAndTeam(port, rep);
  await checkGithubAndDashboard(port, rep);
  await checkDatabase(port, rep);
  await checkIntelligence(port, rep);
  checkPlatformHealth(port, rep, skipPlatformScan);
}

export async function runDoctor(
  args: readonly string[],
  port: DoctorPort,
  io: DoctorIO,
  version: string,
): Promise<number> {
  const parsed = parseDoctorArgs(args);
  if (parsed.version) {
    io.out(`sw-doctor ${version}`);
    return 0;
  }
  if (parsed.help) {
    io.out(renderDoctorHelp(version));
    return 0;
  }

  io.out("");
  io.out("  Shipwright — Doctor");
  io.out(`  ${port.nowLocal()}`);
  io.out("  ══════════════════════════════════════════");

  const rep = new DoctorReporter(io);
  if (parsed.intelligenceOnly) {
    await checkIntelligence(port, rep);
  } else {
    await runAllChecks(port, rep, parsed.skipPlatformScan);
    if (parsed.fix) await runDoctorAutoFix(port, io, parsed.fixDry);
  }
  for (const line of renderDoctorSummary(rep.counts)) io.out(line);
  return 0;
}

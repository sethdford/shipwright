#!/usr/bin/env bun
import { agentStop } from "./adapters/agent/stoppable-agent";
import { allAgentGuards } from "./adapters/agent/timeout-guard";
import { allRunPulses } from "./adapters/delivery/heartbeat-run-pulse";
import { allProcessRunners } from "./adapters/process/bun-process-runner";
import { main } from "./main";
import {
  describeWait,
  exitWhenDone,
  installShutdown,
  lastLineOf,
  reportWhileRunning,
  ShutdownRegistry,
} from "./shutdown";

const shutdown = new ShutdownRegistry();
// First: a caller that sees its call die must not start another one.
shutdown.register(agentStop);
shutdown.register(allProcessRunners);
shutdown.register(allAgentGuards);
shutdown.register(allRunPulses);
const say = (line: string) => process.stderr.write(line);
// Records the last stdout line for the stall report (#9225); what is written is unchanged.
let lastLine: string | undefined;
const stdoutWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
  lastLine = lastLineOf(chunk, lastLine);
  return (stdoutWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
}) as typeof process.stdout.write;
const waitingOn = () =>
  describeWait(
    [...allProcessRunners.describeRunning(), ...allAgentGuards.describeRunning()],
    allProcessRunners.describeFinished(),
    lastLine,
  );
installShutdown(shutdown, process, 2000, () => say(`⚠ stopped by a signal; ${waitingOn()}\n`));
reportWhileRunning(waitingOn, say);

const code = await main(Bun.argv.slice(2));
process.exitCode = code;
exitWhenDone(shutdown, process, code);

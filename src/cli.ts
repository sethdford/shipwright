#!/usr/bin/env bun
import { allAgentGuards } from "./adapters/agent/timeout-guard";
import { allProcessRunners } from "./adapters/process/bun-process-runner";
import { main } from "./main";
import {
  describeWait,
  exitWhenDone,
  installShutdown,
  reportWhileRunning,
  ShutdownRegistry,
} from "./shutdown";

const shutdown = new ShutdownRegistry();
shutdown.register(allProcessRunners);
shutdown.register(allAgentGuards);
const say = (line: string) => process.stderr.write(line);
installShutdown(shutdown, process, 2000, () =>
  say(`⚠ stopped by a signal; ${describeWait(allProcessRunners.describeRunning())}\n`),
);
reportWhileRunning(() => allProcessRunners.describeRunning(), say);

const code = await main(Bun.argv.slice(2));
process.exitCode = code;
exitWhenDone(shutdown, process, code);

#!/usr/bin/env bun
import { allAgentGuards } from "./adapters/agent/timeout-guard";
import { allProcessRunners } from "./adapters/process/bun-process-runner";
import { main } from "./main";
import { exitWhenDone, installShutdown, ShutdownRegistry } from "./shutdown";

const shutdown = new ShutdownRegistry();
shutdown.register(allProcessRunners);
shutdown.register(allAgentGuards);
installShutdown(shutdown, process);

const code = await main(Bun.argv.slice(2));
process.exitCode = code;
exitWhenDone(shutdown, process, code);

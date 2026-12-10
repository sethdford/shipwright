#!/usr/bin/env bun
import { allAgentGuards } from "./adapters/agent/timeout-guard";
import { allProcessRunners } from "./adapters/process/bun-process-runner";
import { main } from "./main";
import { installShutdown, ShutdownRegistry } from "./shutdown";

const shutdown = new ShutdownRegistry();
shutdown.register(allProcessRunners);
shutdown.register(allAgentGuards);
installShutdown(shutdown, process);

process.exitCode = await main(Bun.argv.slice(2));

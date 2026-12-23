#!/usr/bin/env bun
import { allAgentGuards } from "./adapters/agent/timeout-guard";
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
shutdown.register(allProcessRunners);
shutdown.register(allAgentGuards);
const say = (line: string) => process.stderr.write(line);

// Remembers the last line written to stdout so the stall report can say where the command was.
let lastOutput: string | undefined;
const decoder = new TextDecoder();
const stdoutWrite = process.stdout.write;
process.stdout.write = function (this: unknown, chunk: unknown, ...rest: unknown[]) {
  const text =
    typeof chunk === "string" ? chunk : chunk instanceof Uint8Array ? decoder.decode(chunk) : "";
  lastOutput = lastLineOf(text, lastOutput);
  return (stdoutWrite as (...args: unknown[]) => boolean).apply(this, [chunk, ...rest]);
} as typeof process.stdout.write;

const waitingOn = () =>
  describeWait(
    [...allProcessRunners.describeRunning(), ...allAgentGuards.describeRunning()],
    allProcessRunners.describeFinished(),
    lastOutput,
  );
installShutdown(shutdown, process, 2000, () => say(`⚠ stopped by a signal; ${waitingOn()}\n`));
reportWhileRunning(waitingOn, say);

const code = await main(Bun.argv.slice(2));
process.exitCode = code;
exitWhenDone(shutdown, process, code);

import { commands } from "../../src/cli/commands";
import { main } from "../../src/main";
import { createTestEnv } from "../../src/testing/test-env";

/** Runs a command in this process against an empty home. */
export async function runCli(argv: readonly string[]) {
  const env = createTestEnv();
  const lines: string[] = [];
  const io = { out: (t: string) => lines.push(t), err: (t: string) => lines.push(t) };
  try {
    const code = await main(argv, io, commands, undefined, {
      HOME: env.home,
      SHIPWRIGHT_STATE_DIR: env.stateDir,
    });
    return { code, text: lines.join("\n") };
  } finally {
    env.cleanup();
  }
}

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Runs one agent with a temporary folder of its own, and removes the folder afterwards.
 *
 * Claude Code writes its inline settings to a file named after their content, and deletes it when it
 * ends. Agents with the same settings shared that file in `/tmp/claude-<uid>`: the first to finish took
 * it from the others, whose sandbox could then start no command ("bwrap: Can't find source path").
 *
 * `mkdtemp` makes the folder private, which Claude Code requires. Its name is short, because Claude Code
 * also puts sockets there and the path of a socket can only be about 100 characters long.
 */
export async function withOwnTempFolder<T>(run: (folder: string) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), "sw-agent-"));
  try {
    return await run(folder);
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
}

/** Every text file that git tracks in a directory. */
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { RepoFile } from "../../contexts/platform";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";

/** Larger files are data or built, not written. */
const MOST_BYTES = 1_000_000;

async function readTracked(root: string, path: string): Promise<readonly RepoFile[]> {
  const full = join(root, path);
  const info = await stat(full).catch(() => undefined);
  if (!info?.isFile() || info.size > MOST_BYTES) return [];
  const text = await readFile(full, "utf8");
  return text.includes("\0") ? [] : [{ path, text }];
}

export async function trackedFiles(
  runner: ProcessRunner,
  root: string,
): Promise<Result<readonly RepoFile[], AdapterError>> {
  const list = await runner.run({ argv: ["git", "ls-files", "-z"], cwd: root, timeoutMs: 30_000 });
  if (list.exitCode !== 0) return err({ kind: "failed", message: list.stderr.trim() });
  const paths = list.stdout.split("\0").filter(Boolean);
  const files: RepoFile[] = [];
  for (const path of paths) files.push(...(await readTracked(root, path)));
  return ok(files);
}

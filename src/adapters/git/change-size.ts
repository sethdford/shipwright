import { type ChangedFile, isDocPath } from "../../contexts/delivery";
import type { ProcessResult } from "../../shared/kernel/ports";

type Git = (args: readonly string[], stdin?: string) => Promise<ProcessResult>;

const countOf = (text: string | undefined): number | null =>
  text !== undefined && /^\d+$/.test(text) ? Number(text) : null;

/** The rows of `git diff --numstat -z`. A rename has an empty path and then the old and the new one. */
export function parseNumstatZ(stdout: string): ChangedFile[] {
  const tokens = stdout.split("\0");
  const rows: ChangedFile[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const [added, deleted, ...rest] = (tokens[i] ?? "").split("\t");
    if (deleted === undefined) continue;
    const lines = { added: countOf(added), deleted: countOf(deleted) };
    const path = rest.join("\t");
    if (path) rows.push({ path, ...lines });
    else {
      rows.push({ oldPath: tokens[i + 1] ?? "", path: tokens[i + 2] ?? "", ...lines });
      i += 2;
    }
  }
  return rows;
}

/**
 * The docs among `paths` that `base` marks as generated. It is read from the base branch, so a change
 * can't mark its own files. A git that can't do that (before 2.40) marks none, and all of them count.
 */
async function generatedDocs(git: Git, base: string, paths: readonly string[]) {
  const docs = paths.filter(isDocPath);
  if (docs.length === 0) return new Set<string>();
  const r = await git(
    ["check-attr", "-z", "--stdin", `--source=${base}`, "linguist-generated"],
    `${docs.join("\0")}\0`,
  );
  const marked = new Set<string>();
  if (r.exitCode !== 0) return marked;
  const tokens = r.stdout.split("\0");
  for (let i = 0; i + 2 < tokens.length; i += 3) {
    if (/^(?:set|true)$/.test(tokens[i + 2] ?? "")) marked.add(tokens[i] ?? "");
  }
  return marked;
}

/** The files that `range` changes, with what counts toward the size limit; null when git fails. */
export async function changedFileRows(
  git: Git,
  base: string,
  range: readonly string[],
): Promise<readonly ChangedFile[] | null> {
  const r = await git(["diff", "--numstat", "-z", ...range]);
  if (r.exitCode !== 0) return null;
  const rows = parseNumstatZ(r.stdout);
  const paths = rows.flatMap((f) => (f.oldPath ? [f.oldPath, f.path] : [f.path]));
  const marked = await generatedDocs(git, base, paths);
  return rows.map((f) =>
    marked.has(f.path) && (!f.oldPath || marked.has(f.oldPath)) ? { ...f, generated: true } : f,
  );
}

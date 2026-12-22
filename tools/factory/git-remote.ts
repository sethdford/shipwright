import type { TwinPullFile } from "../../src/testing/github-twin";

interface GitCommit {
  readonly sha: string;
  readonly at: string;
  readonly name: string;
  readonly subject: string;
}

/** GitHub's side of git: a bare repository that takes real pushes and does real merges. */
export class FakeGitRemote {
  constructor(readonly path: string) {}

  private git(...args: readonly string[]): string | null {
    const run = Bun.spawnSync(["git", "-C", this.path, ...args], {
      env: {
        PATH: process.env.PATH,
        GIT_AUTHOR_NAME: "github",
        GIT_AUTHOR_EMAIL: "noreply@example.com",
        GIT_COMMITTER_NAME: "github",
        GIT_COMMITTER_EMAIL: "noreply@example.com",
      },
    });
    return run.exitCode === 0 ? run.stdout.toString().trim() : null;
  }

  head(branch: string): string | null {
    return this.git("rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
  }

  files(base: string, head: string): readonly TwinPullFile[] {
    const rows = this.git("diff", "--numstat", `${base}...${head}`) ?? "";
    return rows.split("\n").flatMap((row) => {
      const [additions = "0", deletions = "0", filename] = row.split("\t");
      if (!filename) return [];
      return [{ filename, additions: Number(additions), deletions: Number(deletions) }];
    });
  }

  diff(base: string, head: string, namesOnly: boolean): string {
    const flags = namesOnly ? ["--name-only"] : [];
    return `${this.git("diff", ...flags, `${base}...${head}`) ?? ""}\n`;
  }

  /** The commits of `ref` that touch `path` (all of them without one), newest first. */
  log(ref: string, path?: string): readonly GitCommit[] {
    const rows = this.git(
      "log",
      "--format=%H%x09%cI%x09%an%x09%s",
      ref,
      "--",
      ...(path ? [path] : []),
    );
    return (rows ?? "").split("\n").flatMap((row) => {
      const [sha, at = "", name = "", subject = ""] = row.split("\t");
      return sha ? [{ sha, at, name, subject }] : [];
    });
  }

  /** One commit on `base` with everything from `branch`, or null when they conflict. */
  squash(base: string, branch: string, message: string): string | null {
    const onto = this.head(base);
    const from = this.head(branch);
    if (!onto || !from) return null;
    const tree = this.git("merge-tree", "--write-tree", onto, from);
    const commit = tree && this.git("commit-tree", tree, "-p", onto, "-m", message);
    if (!commit) return null;
    return this.git("update-ref", `refs/heads/${base}`, commit, onto) === null ? null : commit;
  }

  conflicts(base: string, branch: string): boolean {
    const [onto, from] = [this.head(base), this.head(branch)];
    return onto !== null && from !== null && !this.git("merge-tree", "--write-tree", onto, from);
  }

  deleteBranch(branch: string): void {
    this.git("update-ref", "-d", `refs/heads/${branch}`);
  }

  /** Commits that reached main after the project's first one, oldest first. */
  newOnMain(): readonly string[] {
    const shas = this.git("rev-list", "--reverse", "refs/heads/main") ?? "";
    return shas.split("\n").slice(1);
  }

  /** Checks out `ref` into `dir`, a new folder. */
  checkout(ref: string, dir: string): boolean {
    return this.git("worktree", "add", "-q", "--detach", dir, ref) !== null;
  }

  read(branch: string, file: string): string | null {
    return this.git("show", `refs/heads/${branch}:${file}`);
  }
}

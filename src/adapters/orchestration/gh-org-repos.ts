import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { DaemonPorts, OrgRepos } from "../../contexts/orchestration";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { runGhJson } from "../github/gh-json";
import { runOrFail } from "../process/run-or-fail";
import { daemonWorktreeRoot } from "./daemon-worktree";

const Found = z.array(z.object({ repository: z.object({ nameWithOwner: z.string() }) }));
/** The most that one search answers. */
const MOST = "1000";
const CLONE_MS = 15 * 60_000;
const CLONE = "clone";

/** An organization's repositories: found with one search, and cloned beside their checkouts. */
export class GhOrgRepos implements OrgRepos {
  constructor(
    private readonly runner: ProcessRunner,
    private readonly stateDir: string,
    private readonly portsFor: (repo: string, clone: string) => DaemonPorts,
  ) {}

  async withWork(org: string, label: string): Promise<Result<readonly string[], AdapterError>> {
    const argv = ["gh", "search", "issues", "--owner", org, "--label", label, "--state", "open"];
    const rest = ["--archived=false", "--limit", MOST, "--json", "repository"];
    const found = await runGhJson(this.runner, [...argv, ...rest], Found);
    if (!found.ok) return found;
    const names = found.value.map(({ repository }) => repository.nameWithOwner.toLowerCase());
    return ok([...new Set(names)]);
  }

  private cloneOf(repo: string): string {
    return join(daemonWorktreeRoot(this.stateDir), repo, CLONE);
  }

  async cloned(org: string): Promise<readonly string[]> {
    const owner = org.toLowerCase();
    const root = join(daemonWorktreeRoot(this.stateDir), owner);
    const names = existsSync(root) ? readdirSync(root) : [];
    return names.map((name) => `${owner}/${name}`).filter((repo) => existsSync(this.cloneOf(repo)));
  }

  async open(
    repo: string,
  ): Promise<Result<{ readonly ports: DaemonPorts; readonly baseBranch: string }, AdapterError>> {
    const clone = this.cloneOf(repo);
    if (!existsSync(clone)) {
      // Under another name until it is whole: a clone that was cut off is made again.
      const part = `${clone}.part`;
      rmSync(part, { recursive: true, force: true });
      mkdirSync(dirname(clone), { recursive: true });
      const argv = ["gh", "repo", "clone", repo, part];
      const made = await runOrFail(this.runner, { argv, timeoutMs: CLONE_MS });
      if (made.exitCode !== 0) return refuse(made.stderr.trim() || "gh repo clone failed");
      renameSync(part, clone);
    }
    const git = (...args: string[]) =>
      runOrFail(this.runner, { argv: ["git", ...args], cwd: clone, timeoutMs: 60_000 });
    // The repository may have another default branch since it was cloned.
    await git("remote", "set-head", "origin", "--auto");
    const head = await git("symbolic-ref", "--short", "refs/remotes/origin/HEAD");
    const baseBranch = head.stdout.trim().replace(/^origin\//, "");
    if (head.exitCode !== 0 || !baseBranch) return refuse("it has no default branch yet");
    return ok({ ports: this.portsFor(repo, clone), baseBranch });
  }
}

const refuse = (message: string) => err({ kind: "failed" as const, message });

import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProcessResult } from "../../src/shared/kernel/ports";
import { GithubTwin } from "../../src/testing/github-twin";
import { failProc, flagValue, okProc } from "../../src/testing/github-twin/gh-runner-api";
import { answerGh } from "./gh-commands";
import type { FakeGitRemote } from "./git-remote";

export interface GhCall {
  readonly at: number;
  readonly argv: readonly string[];
  readonly exitCode: number;
  readonly stderr: string;
}
/** Answers a call in GitHub's place, or null to let it through. */
export type GhFault = (argv: readonly string[]) => ProcessResult | null;

/** Whether the project's CI passes on a branch. */
export type Ci = (git: FakeGitRemote, branch: string) => boolean;

const shim = (url: string) => `#!${process.execPath}
const stdin = process.stdin.isTTY ? "" : await Bun.stdin.text();
const git = Bun.spawnSync(["git", "config", "--get", "remote.origin.url"], { stderr: "ignore" });
const origin = git.stdout.toString().trim();
const body = JSON.stringify({ argv: ["gh", ...process.argv.slice(2)], stdin, origin });
const res = await (await fetch("${url}", { method: "POST", body, proxy: "" })).json();
process.stdout.write(res.stdout);
process.stderr.write(res.stderr);
process.exitCode = res.exitCode;
`;

/** One repository of the GitHub. Checks on a pull request end as soon as it is opened or pushed to. */
function hostRepo(repo: string, git: FakeGitRemote, fault: GhFault, ci: Ci) {
  const twin = new GithubTwin({ repo, now: () => Date.now() });
  const checked = new Set<string>();

  const syncPulls = () => {
    for (const pull of twin.store.listPulls("open")) {
      const headSha = git.head(pull.headRef);
      if (!headSha) continue;
      if (headSha !== pull.headSha) twin.store.setPullHead(pull.number, headSha);
      if (checked.has(headSha)) continue;
      checked.add(headSha);
      const conclusion = ci(git, pull.headRef) ? "success" : "failure";
      const run = { name: "test", headSha, status: "completed", conclusion } as const;
      twin.store.addCheckRun({ ...run, app: "github-actions" });
    }
  };

  /** The twin knows no git: whether a pull request still merges is added to its answer here. */
  const withConflicts = (argv: readonly string[], res: ProcessResult): ProcessResult => {
    const path = argv.find((a) => /^repos\/[^/]+\/[^/]+\/pulls\/\d+$/.test(a));
    const pull = path && twin.store.getPull(Number(path.split("/").pop()));
    const writes = argv.includes("-X") && argv[argv.indexOf("-X") + 1] !== "GET";
    if (!pull || writes || !res.stdout.startsWith("{")) return res;
    const conflicts = pull.state === "open" && git.conflicts("main", pull.headRef);
    return { ...res, stdout: `${JSON.stringify({ ...JSON.parse(res.stdout), conflicts })}\n` };
  };

  const respond = async (argv: readonly string[], stdin: string): Promise<ProcessResult> => {
    syncPulls();
    try {
      const own = fault(argv) ?? answerGh(twin, git, argv);
      return own ?? withConflicts(argv, await twin.ghRunner().run({ argv, stdin, timeoutMs: 0 }));
    } catch (cause) {
      return failProc(String(cause));
    }
  };

  return { repo, git, store: twin.store, respond };
}
export type HostedRepo = ReturnType<typeof hostRepo>;

/** The questions that are about no single repository, as an organization's daemon asks them. */
function answerForAll(hosts: readonly HostedRepo[], argv: readonly string[]): ProcessResult | null {
  const asked = argv.slice(1, 3).join(" ");
  if (asked === "search issues") {
    const label = flagValue(argv, "--label") ?? "";
    const owner = flagValue(argv, "--owner") ?? "";
    const found = hosts
      .filter(({ repo }) => repo.startsWith(`${owner}/`))
      .flatMap(({ repo, store }) => store.listIssues({ state: "open", label }).map(() => repo));
    const rows = found.map((nameWithOwner) => ({ repository: { nameWithOwner } }));
    return okProc(JSON.stringify(rows.slice(0, Number(flagValue(argv, "--limit") ?? "30"))));
  }
  if (asked !== "repo clone") return null;
  const host = hosts.find(({ repo }) => repo === argv[3]);
  if (!host) return failProc(`Could not resolve to a Repository with the name '${argv[3]}'.`);
  const url = `https://github.com/${host.repo}.git`;
  const clone = Bun.spawnSync(["git", "clone", "-q", host.git.path, argv[4] ?? ""]);
  if (clone.exitCode !== 0) return failProc(clone.stderr.toString());
  Bun.spawnSync(["git", "-C", argv[4] ?? "", "remote", "set-url", "origin", url]);
  return okProc("");
}

const REPO_IN = /(?:^repos\/|github\.com[/:])([\w.-]+\/[\w.-]+?)(?:\.git|\/.*)?$/;

/** A GitHub that other processes can use: a server that owns its repositories, and a `gh` program for the PATH that asks it. */
export function startFakeGithub(
  binDir: string,
  git: FakeGitRemote,
  fault: GhFault = () => null,
  others: Readonly<Record<string, FakeGitRemote>> = {},
  ci: Ci = () => true,
) {
  const main = hostRepo("acme/calc", git, fault, ci);
  const more = Object.entries(others).map(([repo, remote]) => hostRepo(repo, remote, fault, ci));
  const hosts = [main, ...more];
  const calls: GhCall[] = [];

  /** Like `gh`: the repository that the call names, else that of the folder. */
  const hostOf = (argv: readonly string[], origin: string): HostedRepo => {
    const named = flagValue(argv, "-R") ?? flagValue(argv, "--repo");
    const words = [...(named ? [`github.com/${named}`] : []), ...argv, origin];
    const names = words.map((word) => REPO_IN.exec(word)?.[1]);
    return hosts.find(({ repo }) => names.find((name) => name !== undefined) === repo) ?? main;
  };

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const asked = (await request.json()) as { argv: string[]; stdin: string; origin: string };
      const { argv, stdin, origin } = asked;
      const res = answerForAll(hosts, argv) ?? (await hostOf(argv, origin).respond(argv, stdin));
      calls.push({ at: Date.now(), argv, exitCode: res.exitCode, stderr: res.stderr });
      return Response.json(res);
    },
  });
  mkdirSync(binDir, { recursive: true });
  writeFileSync(join(binDir, "gh"), shim(`http://127.0.0.1:${server.port}`));
  chmodSync(join(binDir, "gh"), 0o755);
  return { store: main.store, others: more, calls, stop: () => server.stop(true) };
}

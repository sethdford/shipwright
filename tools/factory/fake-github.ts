import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProcessResult } from "../../src/shared/kernel/ports";
import { GithubTwin } from "../../src/testing/github-twin";
import { failProc } from "../../src/testing/github-twin/gh-runner-api";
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

const shim = (url: string) => `#!${process.execPath}
const stdin = process.stdin.isTTY ? "" : await Bun.stdin.text();
const body = JSON.stringify({ argv: ["gh", ...process.argv.slice(2)], stdin });
const res = await (await fetch("${url}", { method: "POST", body, proxy: "" })).json();
process.stdout.write(res.stdout);
process.stderr.write(res.stderr);
process.exitCode = res.exitCode;
`;

/**
 * A GitHub that other processes can use: a server that owns the twin, and a \`gh\` program for the
 * PATH that asks it. Checks on a pull request pass as soon as it is opened or pushed to.
 */
export function startFakeGithub(binDir: string, git: FakeGitRemote, fault: GhFault = () => null) {
  const twin = new GithubTwin({ repo: "acme/calc", now: () => Date.now() });
  const calls: GhCall[] = [];
  const checked = new Set<string>();

  const syncPulls = () => {
    for (const pull of twin.store.listPulls("open")) {
      const headSha = git.head(pull.headRef);
      if (!headSha) continue;
      if (headSha !== pull.headSha) twin.store.setPullHead(pull.number, headSha);
      if (checked.has(headSha)) continue;
      checked.add(headSha);
      const run = { name: "test", headSha, status: "completed", conclusion: "success" } as const;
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

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const { argv, stdin } = (await request.json()) as { argv: string[]; stdin: string };
      const res = await respond(argv, stdin);
      calls.push({ at: Date.now(), argv, exitCode: res.exitCode, stderr: res.stderr });
      return Response.json(res);
    },
  });
  mkdirSync(binDir, { recursive: true });
  writeFileSync(join(binDir, "gh"), shim(`http://127.0.0.1:${server.port}`));
  chmodSync(join(binDir, "gh"), 0o755);
  return { store: twin.store, calls, stop: () => server.stop(true) };
}

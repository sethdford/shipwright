/** What the usual computer of the tour lacks: a GitHub that answers, and a tmux server. */
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeGithub } from "../factory/fake-github";
import { FakeGitRemote } from "../factory/git-remote";

type Env = Record<string, string>;
type Disconnect = () => void;

function check(argv: readonly string[], cwd: string, env: Env): string {
  const { exitCode, stdout, stderr } = Bun.spawnSync([...argv], { cwd, env });
  if (exitCode !== 0) throw new Error(`${argv.join(" ")}: ${stderr}`);
  return stdout.toString().trim();
}

const PATCH =
  "export const add = (a: number, b: number): number => a + b;\nexport const reaches = (a: number, b: number) => a >= b;\nexport const sub = (a: number, b: number): number => a - b;\n";

/** Issues 1 and 2, and pull request 3, which closes issue 2. What is pushed stays on this disk. */
export function connectGithub(cwd: string, home: string, env: Env): Disconnect {
  const git = (...args: string[]) => check(["git", ...args], cwd, env);
  const bare = join(home, "github", "calc.git");
  mkdirSync(join(home, "github"));
  git("clone", "-q", "--bare", ".", bare);
  git("config", `url.${bare}.pushInsteadOf`, "https://github.com/acme/calc.git");
  git("checkout", "-q", "-b", "feat/sub");
  writeFileSync(join(cwd, "calc.ts"), PATCH);
  git("commit", "-qam", "feat: subtract");
  git("push", "-q", "origin", "feat/sub");
  git("checkout", "-q", "main");

  const remote = new FakeGitRemote(bare);
  const github = startFakeGithub(join(home, "bin"), remote);
  const { store } = github;
  store.createIssue({
    title: "The login page crashes",
    body: "Steps: open /login without a cookie.\n\n## Acceptance criteria\n\n- [ ] The page opens.",
    labels: ["bug"],
  });
  store.createIssue({ title: "Add a sub function", body: "calc needs `sub`.", labels: [] });
  const [headSha, baseSha] = [remote.head("feat/sub") ?? "", remote.head("main") ?? ""];
  store.createPull({
    title: "feat: subtract",
    body: "Closes #2",
    labels: [],
    headRef: "feat/sub",
    headSha,
    baseSha,
    files: remote.files(baseSha, headSha),
  });
  return github.stop;
}

/** The session `work`, as if the person typed from its first pane. */
export function connectTmux(cwd: string, home: string, env: Env): Disconnect {
  const socket = join(home, "tmux.sock");
  rmSync(join(home, "bin", "tmux"));
  // The agent of a new window: it says hello and waits.
  writeFileSync(join(home, "bin", "claude"), "#!/bin/sh\necho ready\nexec sleep 600\n");
  chmodSync(join(home, "bin", "claude"), 0o755);
  const tmux = (...args: string[]) => check(["tmux", "-S", socket, ...args], cwd, env);
  tmux("new-session", "-d", "-s", "work", "-x", "200", "-y", "50");
  env.TMUX = tmux("display-message", "-p", "-t", "work", "#{socket_path},#{pid},0");
  env.TMUX_PANE = tmux("display-message", "-p", "-t", "work", "#{pane_id}");
  return () => tmux("kill-server");
}

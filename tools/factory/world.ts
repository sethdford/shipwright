import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { type Ci, type GhFault, startFakeGithub } from "./fake-github";
import { FakeGitRemote } from "./git-remote";
import { type ModelCall, type ModelTurn, startModel } from "./model-server";
import type { StageOrder } from "./replay";

/** The Shipwright under test: this checkout, or another one, to see whether a rule catches an old bug. */
export const SHIPWRIGHT = resolve(
  process.env.FACTORY_SHIPWRIGHT_ROOT ?? join(import.meta.dir, "../.."),
);

const PROJECT: Readonly<Record<string, string>> = {
  "calc.ts": "export const add = (a: number, b: number): number => a + b;\n",
  "calc.test.ts":
    'import { expect, test } from "bun:test";\nimport { add } from "./calc";\n\ntest("add", () => {\n  expect(add(2, 3)).toBe(5);\n});\n',
  "compare.ts": "export const same = (a: number, b: number): boolean => a === b;\n",
  "compare.test.ts":
    'import { expect, test } from "bun:test";\nimport { same } from "./compare";\n\ntest("same", () => {\n  expect(same(2, 2)).toBe(true);\n  expect(same(2, 3)).toBe(false);\n});\n',
  "package.json": '{ "name": "calc", "private": true, "scripts": { "test": "bun test" } }\n',
  ".gitignore": ".claude/\nnode_modules/\n",
};

/** Settings of `.claude/daemon-config.json`: quick polls, everything else as a user would have it. */
const DAEMON = {
  watch_label: "shipwright",
  poll_interval: 1,
  max_parallel: 2,
  pipeline_template: "autonomous",
  base_branch: "main",
  model: "sonnet",
  max_retries: 2,
};

export interface WorldOptions {
  /** Answers for the model; without it the agents talk to the real one, with the host's sign-in. */
  readonly respond?: (call: ModelCall) => ModelTurn;
  readonly githubFault?: GhFault;
  /** Decides the checks of each pull request; without it they pass. */
  readonly ci?: Ci;
  /** The files of another project than the usual small calculator. */
  readonly project?: Readonly<Record<string, string>>;
  /** Writes the project into its folder instead, for one that is too big or odd for a record. */
  readonly fill?: (work: string) => void;
  /** What its developer did in the folder after cloning it, such as installing packages. */
  readonly prepare?: (work: string, env: Readonly<Record<string, string>>) => void;
  /** Files the project has beside the usual ones. */
  readonly files?: Readonly<Record<string, string>>;
  /** Names of more repositories of the same owner, each with the usual small project. */
  readonly alongside?: readonly string[];
  readonly daemon?: Readonly<Record<string, unknown>>;
  readonly env?: Readonly<Record<string, string>>;
  /** Sets `shipwright cost budget` before anything runs. */
  readonly dailyCapUsd?: number;
}

function makeProject(
  root: string,
  name: string,
  daemon: object,
  files: Readonly<Record<string, string>>,
  fill?: (work: string) => void,
): { work: string; git: FakeGitRemote } {
  const work = join(root, "home", "code", name);
  const bare = join(root, "github", `${name}.git`);
  mkdirSync(join(work, ".claude"), { recursive: true });
  fill?.(work);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(work, file)), { recursive: true });
    writeFileSync(join(work, file), text);
  }
  writeFileSync(join(work, ".claude", "daemon-config.json"), JSON.stringify(daemon));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: work, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "factory");
  git("config", "user.email", "factory@example.com");
  git("add", ".");
  git("commit", "-q", "-m", "feat: a calculator");
  execFileSync("git", ["clone", "-q", "--bare", work, bare]);
  git("remote", "add", "origin", bare);
  git("fetch", "-q", "origin");
  git("branch", "-q", "--set-upstream-to=origin/main");
  return { work, git: new FakeGitRemote(bare) };
}

/** Gives the folders the addresses that repositories on GitHub have; git still goes to this disk. */
function addressAsGithub(root: string, names: readonly string[]): void {
  const config = names.map(
    (n) =>
      `[url "${join(root, "github", n)}.git"]\n  insteadOf = https://github.com/acme/${n}.git\n`,
  );
  writeFileSync(join(root, "home", ".gitconfig"), config.join(""));
  for (const n of names) {
    const url = `https://github.com/acme/${n}.git`;
    execFileSync("git", ["remote", "set-url", "origin", url], { cwd: join(root, "home/code", n) });
  }
}

/** The same steps with shorter waits: the shipped template polls GitHub once a minute. */
function quickTemplate(home: string, name: string): readonly StageOrder[] {
  const shipped = readFileSync(join(SHIPWRIGHT, `templates/pipelines/${name}.json`), "utf8");
  const template = JSON.parse(shipped);
  for (const stage of template.stages) {
    if (stage.id === "steward") Object.assign(stage.config, { poll_interval_s: 1 });
  }
  const dir = join(home, ".shipwright", "pipelines");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.json`), JSON.stringify(template));
  return template.stages;
}

const KEPT_FROM_HOST = ["PATH", "LANG", "LC_ALL", "TMPDIR", "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS"];

const SIGN_IN = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"] as const;

/** Whether this machine has a sign-in that a run with the real model can use. */
export const hasModelSignIn = (): boolean => SIGN_IN.some((k) => process.env[k]);

/** How agents reach the model: the scripted one at `url`, or the real one. */
function modelEnv(url: string | null): Record<string, string> {
  if (url) return { ANTHROPIC_API_KEY: "sk-ant-not-a-real-key", ANTHROPIC_BASE_URL: url };
  return Object.fromEntries(SIGN_IN.flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])));
}

function worldEnv(
  root: string,
  modelUrl: string | null,
  extra: Readonly<Record<string, string>> = {},
) {
  const home = join(root, "home");
  const kept = KEPT_FROM_HOST.flatMap((k) => (process.env[k] ? [[k, process.env[k] ?? ""]] : []));
  const host: Record<string, string> = Object.fromEntries(kept);
  return {
    ...host,
    HOME: home,
    // A fleet starts its daemons in tmux: never in the one of the person at this computer.
    TMUX_TMPDIR: root,
    PATH: `${join(home, "bin")}:${join(home, ".bun", "bin")}:${host.PATH}`,
    ...modelEnv(modelUrl),
    NO_PROXY: "127.0.0.1,localhost",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ...extra,
  };
}

/**
 * A computer with nothing on it but Shipwright, one small project, a GitHub and a model. The
 * daemon, the pipeline, the build loop, `claude`, git, the database and the sandbox are the real ones.
 */
export function createWorld(opts: WorldOptions) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sw-factory-")));
  const home = join(root, "home");
  const daemon = { ...DAEMON, ...opts.daemon };
  const files = { ...(opts.fill ? {} : (opts.project ?? PROJECT)), ...opts.files };
  const { work, git } = makeProject(root, "calc", daemon, files, opts.fill);
  const alongside = opts.alongside ?? [];
  const others = alongside.map((n) => [`acme/${n}`, makeProject(root, n, daemon, files).git]);
  if (alongside.length > 0) addressAsGithub(root, ["calc", ...alongside]);
  const stages = quickTemplate(home, String(daemon.pipeline_template));
  const bunDir = join(home, ".bun", "bin");
  mkdirSync(bunDir, { recursive: true });
  copyFileSync(process.execPath, join(bunDir, "bun"));
  chmodSync(join(bunDir, "bun"), 0o755);
  const born = Date.now();
  const calls: { readonly at: number; readonly call: ModelCall }[] = [];
  const { respond } = opts;
  const model = startModel((call) => {
    calls.push({ at: Date.now(), call });
    return respond?.(call) ?? { status: 500 };
  });
  const github = startFakeGithub(
    join(home, "bin"),
    git,
    opts.githubFault,
    Object.fromEntries(others),
    opts.ci,
  );
  const env = worldEnv(root, respond ? model.url : null, opts.env);
  opts.prepare?.(work, env);
  const state = join(home, ".shipwright");
  const command = ([program = "", ...args]: readonly string[], cwd: string) => {
    const known = { shipwright: join(SHIPWRIGHT, "scripts", "sw"), gh: join(home, "bin", "gh") };
    return Bun.spawn([known[program as keyof typeof known] ?? program, ...args], {
      cwd,
      env,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
  };
  const run = (...args: string[]) => command(["shipwright", ...args], work);
  const dailyCapUsd = opts.dailyCapUsd ?? null;
  return {
    root,
    home,
    dailyCapUsd,
    billed: model.billed,
    work,
    state,
    git,
    /** The pipeline's stages, in their order. */
    stages,
    github,
    calls,
    /** Runs `shipwright <args>` in the project, as a person would. */
    shipwright: run,
    /** Runs `shipwright` or `gh` in `cwd`, as a person would. */
    command,
    /** The same world with another repository in the place of the first one. */
    seenIn(repo: string) {
      const host = github.others.find((h) => h.repo === repo);
      if (!host) throw new Error(`there is no repository ${repo}`);
      return { git: host.git, github: { ...github, store: host.store } };
    },
    /** What the pipelines printed: all of them, or the ones of `issues`. */
    logs(issues?: readonly number[]): string {
      const dir = join(state, "logs");
      if (!existsSync(dir)) return "";
      const names = issues?.map((n) => `issue-${n}.log`);
      const all = [...new Bun.Glob("**/*.log").scanSync(dir)].sort();
      const wanted = all.filter((f) => names?.includes(f) ?? true);
      const files = wanted.map((f) => `── ${f}\n${readFileSync(join(dir, f), "utf8")}`);
      return files.join("\n");
    },
    /** Milliseconds since the scripted model was last asked anything; the real one is not seen here. */
    idleMs: (): number => Date.now() - (calls.at(-1)?.at ?? born),
    /** The running daemon's process id, from its own pid file. */
    daemonPid(): number | null {
      const file = join(state, "daemon.pid");
      const pid = existsSync(file) ? Number.parseInt(readFileSync(file, "utf8"), 10) : 0;
      return pid > 0 ? pid : null;
    },
    close(keep = false) {
      model.stop();
      github.stop();
      if (!keep) rmSync(root, { recursive: true, force: true });
    },
  };
}
export type World = ReturnType<typeof createWorld>;

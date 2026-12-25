/** Read-only questions about a GitHub repository. No answer from GitHub is an error, never "none". */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import {
  aggregateBlameAuthors,
  decodeContents,
  parseCodeowners,
  parseCount,
  parseGitRemoteSlug,
  parseSearch,
  summarizeActionRuns,
  summarizeCommitHistory,
  truncateSearchText,
} from "../domain/github-query";

export interface GithubQueryIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright github — Read-only GitHub repository context, CODEOWNERS & cache",
  "",
  "USAGE",
  "  shipwright github <command> [<owner> <repo>] [<argument>]",
  "",
  "  Without <owner> <repo> the origin remote says which repository.",
  "",
  "COMMANDS",
  "  detect-repo          Which repository the origin remote names",
  "  context              Contributors, open alerts and branch protection in one answer",
  "  contributors         Who contributed (kept for an hour)",
  "  codeowners           The rules in CODEOWNERS",
  "  protection [branch]  The protection of a branch (default main)",
  "  security             Open code scanning alerts",
  "  dependabot           Open Dependabot alerts",
  "  history <path>       The last commits that changed a file",
  "  blame <path>         Who changed a file, and how often, in its last commits",
  "  frequency <path>     How many commits changed a file",
  "  actions [workflow]   The last runs of a workflow (default ci.yml)",
  "  similar <text>       Issues that say something similar",
  "  cache [clear]        How much is kept, or forget it",
].join("\n");

const CONTRIBUTORS_TTL_MS = 3_600_000;
const NOT_PROTECTED = '{"protected":false}';

interface Question {
  readonly ws: WorkspaceStore;
  readonly owner: string;
  readonly repo: string;
  readonly argument: string;
}
type Answer = Result<string, string>;
type Ask = (q: Question) => Promise<Answer>;

async function gh(ws: WorkspaceStore, args: readonly string[]): Promise<Answer> {
  if (/^(1|true)$/.test(ws.env.NO_GITHUB ?? "")) {
    return err("NO_GITHUB is set, so GitHub was not asked");
  }
  const r = await ws.run(["gh", "api", ...args]);
  if (r.exitCode === 0) return ok(r.stdout.trim());
  const why = r.stderr.trim() || `gh exited ${r.exitCode}`;
  return err(`GitHub did not answer: ${why}`);
}

const rest = ({ ws, owner, repo }: Question, path: string): Promise<Answer> =>
  gh(ws, [`repos/${owner}/${repo}/${path}`]);

async function then(
  answer: Answer | Promise<Answer>,
  read: (raw: string) => unknown,
): Promise<Answer> {
  const raw = await answer;
  if (!raw.ok) return raw;
  try {
    return ok(JSON.stringify(read(raw.value)));
  } catch {
    return err("GitHub's answer could not be read");
  }
}

const cacheDir = (ws: WorkspaceStore): string => `${ws.home}/.shipwright/github-cache`;

/** Only answers are kept: a refusal is asked again. */
async function kept(ws: WorkspaceStore, key: string, ask: () => Promise<Answer>): Promise<Answer> {
  const path = `${cacheDir(ws)}/${key}.json`;
  try {
    const entry = JSON.parse((await ws.readText(path)) ?? "{}");
    const age = Date.now() - Number(entry.savedAt);
    if (age <= CONTRIBUTORS_TTL_MS && typeof entry.value === "string") return ok(entry.value);
  } catch {
    // An unreadable entry is replaced below.
  }
  const answer = await ask();
  if (answer.ok) {
    await ws.writeText(path, JSON.stringify({ savedAt: Date.now(), value: answer.value }));
  }
  return answer;
}

const contributors: Ask = (q) =>
  kept(q.ws, `contributors_${q.owner}_${q.repo}`, () => rest(q, "contributors?per_page=100"));

/** GitHub says "not found" for a branch without protection. */
const protection: Ask = async (q) => {
  const branch = encodeURIComponent(q.argument || "main");
  const answer = await rest(q, `branches/${branch}/protection`);
  return !answer.ok && /branch not protected/i.test(answer.error) ? ok(NOT_PROTECTED) : answer;
};

const security: Ask = (q) => rest(q, "code-scanning/alerts?state=open&per_page=100");
const dependabot: Ask = (q) => rest(q, "dependabot/alerts?state=open&per_page=100");
const commits: Ask = (q) => rest(q, `commits?path=${encodeURIComponent(q.argument)}&per_page=100`);

/** The places where GitHub itself looks, in its order. */
const codeowners: Ask = async (q) => {
  for (const place of [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"]) {
    const answer = await rest(q, `contents/${place}`);
    if (answer.ok) return then(answer, (raw) => parseCodeowners(decodeContents(raw)));
    if (!/HTTP 404/.test(answer.error)) return answer;
  }
  return ok("[]");
};

const COUNT_QUERY =
  "query($owner:String!,$repo:String!,$path:String!){repository(owner:$owner,name:$repo){defaultBranchRef{target{... on Commit{history(path:$path){totalCount}}}}}}";

const frequency: Ask = ({ ws, owner, repo, argument }) => {
  const values = [`owner=${owner}`, `repo=${repo}`, `path=${argument}`].flatMap((v) => ["-f", v]);
  return then(gh(ws, ["graphql", "-f", `query=${COUNT_QUERY}`, ...values]), parseCount);
};

const similar: Ask = ({ ws, owner, repo, argument }) => {
  const words = `${truncateSearchText(argument)} repo:${owner}/${repo} is:issue`;
  const query = ["-X", "GET", "search/issues", "-f", `q=${words}`, "-F", "per_page=10"];
  return then(gh(ws, query), parseSearch);
};

/** `null` stands for what GitHub did not tell; `unanswered` says why. */
const context: Ask = async (q) => {
  const ask = { contributors, security, dependabot, protection };
  const names = Object.keys(ask) as (keyof typeof ask)[];
  const main = { ...q, argument: "" };
  const answers = await Promise.all(names.map((name) => ask[name](main)));
  const refused = names.flatMap((name, i) => {
    const answer = answers[i];
    return answer && !answer.ok ? [[name, answer.error] as const] : [];
  });
  if (refused.length === names.length) return err(refused[0]?.[1] ?? "GitHub did not answer");
  const [people, alerts, updates, rules] = answers.map((a) => (a.ok ? JSON.parse(a.value) : null));
  return ok(
    JSON.stringify({
      owner: q.owner,
      repo: q.repo,
      contributor_count: people?.length ?? null,
      security_alert_count: alerts?.length ?? null,
      dependabot_alert_count: updates?.length ?? null,
      branch_protection: rules,
      ...(refused.length > 0 ? { unanswered: Object.fromEntries(refused) } : {}),
    }),
  );
};

const QUESTIONS: Readonly<Record<string, { readonly ask: Ask; readonly about?: string }>> = {
  context: { ask: context },
  contributors: { ask: contributors },
  codeowners: { ask: codeowners },
  protection: { ask: protection },
  security: { ask: security },
  dependabot: { ask: dependabot },
  history: { ask: (q) => then(commits(q), summarizeCommitHistory), about: "<path>" },
  blame: { ask: (q) => then(commits(q), aggregateBlameAuthors), about: "<path>" },
  actions: {
    ask: (q) => {
      const workflow = encodeURIComponent(q.argument || "ci.yml");
      return then(rest(q, `actions/workflows/${workflow}/runs`), summarizeActionRuns);
    },
  },
  frequency: { ask: frequency, about: "<path>" },
  similar: { ask: similar, about: "<text>" },
};

async function originSlug(ws: WorkspaceStore): Promise<{ owner: string; repo: string } | null> {
  const r = await ws.run(["git", "remote", "get-url", "origin"], { cwd: ws.cwd });
  return r.exitCode === 0 ? parseGitRemoteSlug(r.stdout) : null;
}

async function runCache(clear: boolean, ws: WorkspaceStore, io: GithubQueryIO): Promise<number> {
  const dir = cacheDir(ws);
  const files = (await ws.listDir(dir)).filter((f) => f.endsWith(".json"));
  if (clear) for (const f of files) await ws.remove(`${dir}/${f}`);
  io.out(
    clear
      ? `Cleared ${files.length} cache entries.`
      : `GitHub cache: ${files.length} entries in ${dir}`,
  );
  return 0;
}

export async function runGithubQuery(
  args: readonly string[],
  ws: WorkspaceStore,
  io: GithubQueryIO,
): Promise<number> {
  const [sub = "help", ...given] = args;
  if (["help", "--help", "-h"].includes(sub)) {
    io.out(HELP_TEXT);
    return 0;
  }
  if (sub === "cache") return runCache(given[0] === "clear", ws, io);
  const named = given.length >= 2;
  const slug = named ? { owner: given[0] ?? "", repo: given[1] ?? "" } : await originSlug(ws);
  if (!slug) {
    io.err("Could not detect GitHub repository from git origin");
    return 1;
  }
  if (sub === "detect-repo") {
    io.out(`${slug.owner}/${slug.repo}`);
    return 0;
  }
  const question = QUESTIONS[sub];
  const argument = (named ? given[2] : given[0]) ?? "";
  if (!question || (question.about && !argument)) {
    io.err(question ? `github ${sub} needs ${question.about}` : `Unknown command: ${sub}`);
    return 1;
  }
  const answer = await question.ask({ ws, ...slug, argument });
  if (answer.ok) io.out(answer.value);
  else io.err(`github ${sub} (${slug.owner}/${slug.repo}): ${answer.error}`);
  return answer.ok ? 0 : 1;
}

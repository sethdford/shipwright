/**
 * Port of `scripts/sw-github-graphql.sh` (F2/F10 — read-only GitHub REST/GraphQL context + TTL cache).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  aggregateBlameAuthors,
  parseCodeowners,
  parseGitRemoteSlug,
  summarizeActionRuns,
  summarizeCommitHistory,
  truncateSearchText,
} from "../domain/github-query";

export interface GithubQueryIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright github — Read-only GitHub repository context, CODEOWNERS & TTL cache",
  "",
  "USAGE",
  "  shipwright github <detect-repo|context|contributors|codeowners|protection|security|dependabot|history|blame|actions|frequency|similar|cache|help>",
].join("\n");

function isNoGithub(ws: WorkspaceStore): boolean {
  return ws.env.NO_GITHUB === "true" || ws.env.NO_GITHUB === "1";
}

function cacheDir(ws: WorkspaceStore): string {
  return `${ws.home}/.shipwright/github-cache`;
}

async function emitEvent(ws: WorkspaceStore, type: string, key: string): Promise<void> {
  const file = ws.env.EVENTS_FILE ?? `${ws.home}/.shipwright/events.jsonl`;
  const prev = (await ws.readText(file)) ?? "";
  await ws.writeText(
    file,
    `${prev}${JSON.stringify({ type, key, ts: new Date().toISOString() })}\n`,
  );
}

async function cachedRead(
  ws: WorkspaceStore,
  key: string,
  ttlSeconds: number,
  fetcher: () => Promise<string>,
): Promise<string> {
  const path = `${cacheDir(ws)}/${key}.json`;
  const raw = await ws.readText(path);
  if (raw) {
    try {
      const env = JSON.parse(raw) as { savedAt?: number; value?: string };
      if (typeof env.savedAt === "number" && Date.now() - env.savedAt <= ttlSeconds * 1000) {
        await emitEvent(ws, "github.cache_hit", key);
        return env.value ?? raw;
      }
    } catch {
      /* ignore corrupt cache entry */
    }
  }
  await emitEvent(ws, "github.cache_miss", key);
  const value = await fetcher();
  await ws.writeText(path, JSON.stringify({ savedAt: Date.now(), value }));
  return value;
}

async function ghGet(ws: WorkspaceStore, path: string, fallback: string): Promise<string> {
  if (isNoGithub(ws)) return fallback;
  const r = await ws.run(["gh", "api", path]);
  return r.exitCode === 0 && r.stdout.trim() ? r.stdout.trim() : fallback;
}

async function handleCache(
  args: readonly string[],
  ws: WorkspaceStore,
  io: GithubQueryIO,
): Promise<number> {
  const sub = args[1] ?? "status";
  const dir = cacheDir(ws);
  if (sub === "clear") {
    const files = await ws.listDir(dir);
    for (const f of files) {
      if (f.endsWith(".json")) await ws.remove(`${dir}/${f}`);
    }
    io.out(`Cleared ${files.length} cache entries.`);
    return 0;
  }
  const files = await ws.listDir(dir);
  io.out(`GitHub cache: ${files.length} entries in ${dir}`);
  return 0;
}

async function handleRepoContext(
  owner: string,
  repo: string,
  ws: WorkspaceStore,
  io: GithubQueryIO,
): Promise<number> {
  const contributors = JSON.parse(
    await ghGet(ws, `repos/${owner}/${repo}/contributors`, "[]"),
  ) as unknown[];
  const sec = JSON.parse(
    await ghGet(ws, `repos/${owner}/${repo}/code-scanning/alerts`, "[]"),
  ) as unknown[];
  const dep = JSON.parse(
    await ghGet(ws, `repos/${owner}/${repo}/dependabot/alerts`, "[]"),
  ) as unknown[];
  const protRaw = await ghGet(
    ws,
    `repos/${owner}/${repo}/branches/main/protection`,
    '{"protected":false}',
  );
  const prot = JSON.parse(protRaw) as Record<string, unknown>;
  io.out(
    JSON.stringify({
      owner,
      repo,
      contributor_count: Array.isArray(contributors) ? contributors.length : 0,
      security_alert_count: Array.isArray(sec) ? sec.length : 0,
      dependabot_alert_count: Array.isArray(dep) ? dep.length : 0,
      branch_protection: prot,
    }),
  );
  return 0;
}

async function handleEndpointQuery(
  sub: string,
  owner: string,
  repo: string,
  args: readonly string[],
  ws: WorkspaceStore,
  io: GithubQueryIO,
): Promise<number> {
  if (sub === "contributors") {
    const data = await cachedRead(ws, `contributors_${owner}_${repo}`, 3600, () =>
      ghGet(ws, `repos/${owner}/${repo}/contributors`, "[]"),
    );
    io.out(data);
    return 0;
  }
  if (sub === "codeowners") {
    const raw = await ghGet(ws, `repos/${owner}/${repo}/contents/.github/CODEOWNERS`, "");
    const decoded = raw && !raw.startsWith("{") ? atob(raw.replace(/\s+/g, "")) : "";
    io.out(JSON.stringify(parseCodeowners(decoded)));
    return 0;
  }
  const restMap: Record<string, [string, string]> = {
    protection: [
      `repos/${owner}/${repo}/branches/${args[3] ?? "main"}/protection`,
      '{"protected":false}',
    ],
    security: [`repos/${owner}/${repo}/code-scanning/alerts`, "[]"],
    dependabot: [`repos/${owner}/${repo}/dependabot/alerts`, "[]"],
  };
  const rest = restMap[sub];
  if (rest) {
    io.out(await ghGet(ws, rest[0], rest[1]));
    return 0;
  }
  return handleHistoryAndActions(sub, owner, repo, args, ws, io);
}

async function handleGraphqlSub(
  sub: string,
  target: string,
  ws: WorkspaceStore,
  io: GithubQueryIO,
): Promise<number> {
  if (sub === "frequency") {
    if (isNoGithub(ws)) {
      io.out("0");
      return 0;
    }
    const r = await ws.run(["gh", "api", "graphql"]);
    try {
      const parsed = JSON.parse(r.stdout) as {
        data?: {
          repository?: { defaultBranchRef?: { target?: { history?: { totalCount?: number } } } };
        };
      };
      io.out(String(parsed.data?.repository?.defaultBranchRef?.target?.history?.totalCount ?? 0));
    } catch {
      io.out("0");
    }
    return 0;
  }
  if (isNoGithub(ws)) {
    io.out("[]");
    return 0;
  }
  const _q = truncateSearchText(target);
  const r = await ws.run(["gh", "api", "graphql"]);
  try {
    const parsed = JSON.parse(r.stdout) as { data?: { search?: { nodes?: unknown[] } } };
    io.out(JSON.stringify(parsed.data?.search?.nodes ?? []));
  } catch {
    io.out("[]");
  }
  return 0;
}

async function handleHistoryAndActions(
  sub: string,
  owner: string,
  repo: string,
  args: readonly string[],
  ws: WorkspaceStore,
  io: GithubQueryIO,
): Promise<number> {
  const target = args[3] ?? "";
  if (sub === "history") {
    const raw = await ghGet(
      ws,
      `repos/${owner}/${repo}/commits?path=${encodeURIComponent(target)}`,
      "[]",
    );
    io.out(JSON.stringify(summarizeCommitHistory(raw)));
    return 0;
  }
  if (sub === "blame") {
    const raw = await ghGet(
      ws,
      `repos/${owner}/${repo}/commits?path=${encodeURIComponent(target)}`,
      "[]",
    );
    io.out(JSON.stringify(aggregateBlameAuthors(raw)));
    return 0;
  }
  if (sub === "actions") {
    const raw = await ghGet(
      ws,
      `repos/${owner}/${repo}/actions/workflows/${target || "ci.yml"}/runs`,
      '{"workflow_runs":[]}',
    );
    io.out(JSON.stringify(summarizeActionRuns(raw)));
    return 0;
  }
  if (sub === "frequency" || sub === "similar") return handleGraphqlSub(sub, target, ws, io);
  io.err(`Unknown command: ${sub}`);
  return 1;
}

export async function runGithubQuery(
  args: readonly string[],
  ws: WorkspaceStore,
  io: GithubQueryIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (sub === "cache") return handleCache(args, ws, io);
  if (sub === "detect-repo") {
    const r = await ws.run(["git", "remote", "get-url", "origin"], { cwd: ws.cwd });
    const slug = r.exitCode === 0 ? parseGitRemoteSlug(r.stdout) : null;
    if (!slug) {
      io.err("Could not detect GitHub repository from git origin");
      return 1;
    }
    io.out(`${slug.owner}/${slug.repo}`);
    return 0;
  }
  const owner = args[1] ?? "";
  const repo = args[2] ?? "";
  if (sub === "context") return handleRepoContext(owner, repo, ws, io);
  return handleEndpointQuery(sub, owner, repo, args, ws, io);
}

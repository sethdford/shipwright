/** A person starts two pipelines at once, in the background, and goes on working in the same folder. */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { until } from "./dashboard";
import { FEATURES, issueFor } from "./engineer";
import type { Rule } from "./rules";
import type { World } from "./world";

const RUNS_MS = 240_000;
/** Starting takes a second or two; a run takes far longer. */
const AT_ONCE_MS = 20_000;

/** A chat channel that keeps what it is told. */
function openChannel() {
  const said: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      said.push(((await req.json()) as { text: string }).text);
      return new Response("ok");
    },
  });
  return { said, url: `http://127.0.0.1:${server.port}/hook`, close: () => server.stop(true) };
}

async function start(w: World, issue: number, channel: string): Promise<readonly string[]> {
  const from = Date.now();
  const how = ["--worktree", "--detach", "--slack-webhook", channel];
  const quick = ["--pipeline", "autonomous", "--skip-gates"];
  const child = w.shipwright("pipeline", "start", "--issue", String(issue), ...how, ...quick);
  const [code, out, wrong] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  const took = Date.now() - from;
  if (code === 0 && out.includes("runs in the background") && took < AT_ONCE_MS) return [];
  return [`pipeline start --detach ended with ${code} after ${took} ms: ${out}${wrong}`];
}

/** What the runs must leave alone and behind. */
function left(w: World, before: string, said: readonly string[]): readonly string[] {
  const folder = join(w.home, "shipwright-worktrees");
  const checkouts = existsSync(folder) ? readdirSync(folder) : [];
  const finished = said.filter((t) => t.startsWith("Shipwright finished")).length;
  return [
    ...(whereIs(w) === before ? [] : [`the person's folder moved from ${before} to ${whereIs(w)}`]),
    ...(checkouts.length === 0 ? [] : [`checkouts were left: ${checkouts.join(", ")}`]),
    ...(finished === 2 ? [] : [`the channel was told: ${said.join(" | ")}`]),
  ];
}

/** The branch and the commit that the person's folder is on. */
function whereIs(w: World): string {
  const argv = ["git", "rev-parse", "--abbrev-ref", "HEAD", "HEAD"];
  return Bun.spawnSync(argv, { cwd: w.work }).stdout.toString().trim().replaceAll("\n", " ");
}

export async function startTwoAtOnce(w: World): Promise<readonly string[]> {
  const wanted = FEATURES.filter((f) => ["reaches", "below"].includes(f.name));
  const issues = wanted.map((f) => w.github.store.createIssue({ ...issueFor(f), labels: [] }));
  const channel = openChannel();
  try {
    const before = whereIs(w);
    const started = await Promise.all(issues.map((i) => start(w, i.number, channel.url)));
    if (started.flat().length > 0) return started.flat();
    const ended = () => channel.said.filter((t) => !t.startsWith("Shipwright started")).length;
    if (!(await until(() => ended() >= 2, RUNS_MS))) {
      return [`${ended()} of 2 runs ended; the channel was told: ${channel.said.join(" | ")}`];
    }
    await until(() => left(w, before, channel.said).length === 0, AT_ONCE_MS);
    return left(w, before, channel.said);
  } finally {
    channel.close();
  }
}

export const bothMerged: Rule = ({ issues, pulls }) => [
  ...(pulls.filter((p) => p.state === "merged").length === 2 ? [] : ["not both were merged"]),
  ...issues
    .filter((i) => i.state !== "closed")
    .map((i) => `issue #${i.number} is still ${i.state}`),
];

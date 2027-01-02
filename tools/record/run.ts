/**
 * Writes the merge record (ADR-0056) as merge-record.json and README.md.
 *
 * It also follows every merge of the pipeline afterwards (ADR-0108), for which it needs the whole git history.
 *
 *   bun tools/record/run.ts --repo owner/name --events ~/.shipwright/events.jsonl --out DIR
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BunProcessRunner } from "../../src/adapters/process/bun-process-runner";
import { followMerges, type Merged } from "./after";
import { uniqueMerges, withAfter } from "./after-summary";
import { classifyIssue } from "./classify";
import { collectIssues, ghGet, parseRunEvents } from "./collect";
import { readFlags } from "./flags";
import { foldSplits } from "./split";
import { buildRecord, renderMarkdown } from "./summary";

/** The day the rebuilt CI pipeline first ran. A fixed start, so no bad week can be left out. */
export const RECORD_SINCE = "2026-11-26";

const { repo, events, out } = readFlags(process.argv.slice(2), ["repo", "events", "out"]);
if (!repo || !events || !out) throw new Error("--repo, --events and --out are required");
if (!existsSync(events)) throw new Error(`no event log at ${events}`);

const runEvents = parseRunEvents(readFileSync(events, "utf8"));
const issues = await collectIssues(ghGet, repo, RECORD_SINCE);
const lines = issues.flatMap((issue) => classifyIssue(issue, runEvents) ?? []);
const alone = new Set(lines.flatMap((l) => (l.outcome === "merged_alone" ? [l.pr] : [])));
const merges = issues.flatMap(({ prs }) =>
  prs.flatMap((pr): Merged[] => {
    const { number, mergedAt, mergeSha: sha, labels } = pr;
    return mergedAt && sha ? [{ pr: number, sha, mergedAt, alone: alone.has(number), labels }] : [];
  }),
);
const runner = new BunProcessRunner();
const git = (args: readonly string[], stdin?: string) =>
  runner.run({ argv: ["git", ...args], cwd: process.cwd(), stdin, timeoutMs: 60_000 });
const nowMs = Date.now();
const after = await followMerges(git, uniqueMerges(merges), nowMs);
const record = withAfter(buildRecord(repo, RECORD_SINCE, nowMs, foldSplits(lines, issues)), after);

mkdirSync(out, { recursive: true });
writeFileSync(join(out, "merge-record.json"), `${JSON.stringify(record, null, 2)}\n`);
writeFileSync(join(out, "README.md"), renderMarkdown(record));
console.log(`${record.all.mergedAlone} of ${record.all.tried} issues merged with no help`);

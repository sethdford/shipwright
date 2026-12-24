/**
 * Writes the merge record (ADR-0056) as merge-record.json and README.md.
 *
 *   bun tools/record/run.ts --repo owner/name --events ~/.shipwright/events.jsonl --out DIR
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
const record = buildRecord(repo, RECORD_SINCE, Date.now(), foldSplits(lines, issues));

mkdirSync(out, { recursive: true });
writeFileSync(join(out, "merge-record.json"), `${JSON.stringify(record, null, 2)}\n`);
writeFileSync(join(out, "README.md"), renderMarkdown(record));
console.log(`${record.all.mergedAlone} of ${record.all.tried} issues merged with no help`);

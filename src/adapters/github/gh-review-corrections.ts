import { z } from "zod";
import type { Correction, ReviewCorrections } from "../../contexts/governance";
import type { AdapterError, ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { runOrFail } from "../process/run-or-fail";
import { classifyGhError } from "./gh-json";
import { parseLines } from "./gh-steward-reader";

/** The latest comments on lines of pull requests. */
const PATH = "repos/{owner}/{repo}/pulls/comments?sort=created&direction=desc&per_page=100";
const FIELDS =
  '.[] | {body, path, url: .html_url, hunk: .diff_hunk, type: (.user.type // "User"), association: .author_association, from: .original_start_line, to: .original_line}';
const SUGGESTION = /```suggestion[^\n]*\n([\s\S]*?)```/;

/** Anybody can comment on a public repository. Only these may push to it, so only their word can become a rule. */
const MAY_PUSH = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

const Row = z.object({
  ...{ body: z.string(), path: z.string(), url: z.string(), hunk: z.string() },
  ...{ type: z.string(), association: z.string() },
  ...{ from: z.number().nullish(), to: z.number().nullish() },
});

/** The commented lines are the last ones of the hunk that GitHub sends along. */
function correctionOf(row: z.infer<typeof Row>): Correction | null {
  const suggestion = SUGGESTION.exec(row.body.replaceAll("\r", ""));
  if (!suggestion || row.type === "Bot" || !MAY_PUSH.has(row.association)) return null;
  const count = row.to && row.from ? row.to - row.from + 1 : 1;
  const lines = row.hunk.split("\n").filter((l) => !l.startsWith("-"));
  return {
    ...{ path: row.path, url: row.url, after: suggestion[1]?.trim() ?? "" },
    before: lines
      .slice(-count)
      .map((l) => l.slice(1))
      .join("\n")
      .trim(),
    said: row.body.replaceAll("\r", "").replace(SUGGESTION, "").trim(),
  };
}

export class GhReviewCorrections implements ReviewCorrections {
  constructor(private readonly runner: ProcessRunner) {}

  async corrections(root: string): Promise<Result<readonly Correction[], AdapterError>> {
    const argv = ["gh", "api", "-X", "GET", PATH, "--jq", FIELDS];
    const r = await runOrFail(this.runner, { argv, cwd: root, timeoutMs: 60_000 });
    if (r.exitCode !== 0 || r.timedOut) return err(classifyGhError(r));
    const rows = parseLines(r.stdout, Row);
    return rows.ok ? ok(rows.value.flatMap((row) => correctionOf(row) ?? [])) : rows;
  }
}

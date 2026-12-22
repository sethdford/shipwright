/** The page that `shipwright public-dashboard` shares: the last runs as one HTML file. Pure (F1). */
import type { RunSummary } from "../../../shared/kernel/run-summary";

/**
 * What strangers may see. `stages_only`: issue numbers, results, stages and times. `anonymized`: the
 * same without issue numbers. `public`: also goals, costs and links to pull requests.
 */
export const PRIVACY_LEVELS = ["stages_only", "anonymized", "public"] as const;
export type Privacy = (typeof PRIVACY_LEVELS)[number];

export const isPrivacy = (value: string): value is Privacy =>
  PRIVACY_LEVELS.some((level) => level === value);

const MOST_RUNS = 50;
const ENTITIES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const esc = (text: string): string => text.replace(/[&<>"']/g, (c) => ENTITIES[c] ?? c);

const STYLE =
  "body{font:16px/1.5 system-ui,sans-serif;margin:2rem auto;max-width:60rem;padding:0 1rem;color-scheme:light dark}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:.4rem .6rem;border-bottom:1px solid #8884}";

type Column = readonly [title: string, cell: (run: RunSummary) => string];

const ISSUE: Column = ["Issue", (run) => (run.issue ? `#${esc(run.issue)}` : "")];
const COMMON: readonly Column[] = [
  ["Result", (run) => run.status],
  ["Stages done", (run) => esc(run.stages.join(", "))],
  ["Started", (run) => esc(run.startedAt)],
  ["Duration", (run) => `${run.durationS} s`],
];
const DETAILS: readonly Column[] = [
  ["Goal", (run) => esc(run.goal?.split("\n")[0] ?? "")],
  ["Cost", (run) => `$${run.costUsd.toFixed(2)}`],
  ["Pull request", (run) => pullRequest(run.prUrl)],
];
const COLUMNS: Readonly<Record<Privacy, readonly Column[]>> = {
  stages_only: [ISSUE, ...COMMON],
  anonymized: COMMON,
  public: [ISSUE, ...COMMON, ...DETAILS],
};

function pullRequest(url: string | undefined): string {
  if (!url?.startsWith("https://")) return "";
  return `<a href="${esc(url)}" rel="noopener">${esc(url.split("/").slice(-2).join(" "))}</a>`;
}

export interface PageOptions {
  readonly title: string;
  readonly privacy: Privacy;
  readonly at: string;
}

export function renderPublicPage(runs: readonly RunSummary[], options: PageOptions): string {
  const columns = COLUMNS[options.privacy];
  const latest = [...runs].reverse().slice(0, MOST_RUNS);
  const count = (status: RunSummary["status"]) => runs.filter((r) => r.status === status).length;
  const head = columns.map(([title]) => `<th>${title}</th>`).join("");
  const rows = latest.map((run) => {
    const cells = columns.map(([, cell]) => `<td>${cell(run)}</td>`).join("");
    return `<tr>${cells}</tr>`;
  });
  const title = esc(options.title);
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>${STYLE}</style></head>
<body>
<h1>${title}</h1>
<p>${runs.length} runs: ${count("success")} succeeded, ${count("failure")} failed, ${count("running")} running, ${count("waiting")} waiting for a person.</p>
<table><thead><tr>${head}</tr></thead><tbody>
${rows.join("\n")}
</tbody></table>
<p>As of ${esc(options.at)}.${runs.length > MOST_RUNS ? ` The last ${MOST_RUNS} runs are listed.` : ""}</p>
</body>
</html>
`;
}

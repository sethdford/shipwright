import type { PipelineState } from "./pipeline-types";

/** Slack reads these three signs as markup, and a goal can come from anyone. */
const plain = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const goalOf = ({ goal, issueNumber }: PipelineState): string => {
  const [first = ""] = goal.split("\n");
  const said = plain(first.slice(0, 200));
  return issueNumber ? `#${issueNumber} ${said}` : said;
};

export const startNotice = (state: PipelineState): string =>
  `Shipwright started: ${goalOf(state)} (${state.templateName})`;

/** What a chat channel is told when a run ends or waits. */
export function endNotice(state: PipelineState): string {
  const pr = state.prUrl ? ` ${state.prUrl}` : "";
  if (state.status === "complete") return `Shipwright finished: ${goalOf(state)}${pr}`;
  if (state.status === "waiting_approval") {
    return `Shipwright waits for a person at ${state.currentStage}: ${goalOf(state)}${pr}`;
  }
  const why = plain(state.lastError.split("\n")[0]?.slice(0, 300) ?? "");
  const head = `Shipwright stopped at ${state.currentStage || "the start"}: ${goalOf(state)}${pr}`;
  return why ? `${head}\n${why}` : head;
}

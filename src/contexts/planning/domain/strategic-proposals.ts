/** Reads the issues that a model proposed for `shipwright strategic` (F1: no I/O). */

export interface StrategicParsedIssue {
  readonly title: string;
  readonly priority: string;
  readonly complexity: string;
  readonly strategyArea: string;
  readonly description: string;
  readonly acceptance: string;
}

export function parseStrategicProposals(response: string): StrategicParsedIssue[] {
  const blocks = response
    .split(/^---$/m)
    .map((b) => b.trim())
    .filter((b) => b.includes("ISSUE_TITLE:"));
  return blocks.map((block) => {
    const field = (name: string, fallback = "") =>
      new RegExp(`^${name}:\\s*(.+)$`, "m").exec(block)?.[1]?.trim() ?? fallback;
    const accIdx = block.indexOf("ACCEPTANCE:");
    return {
      title: field("ISSUE_TITLE", "Strategic improvement"),
      priority: field("PRIORITY", "P1"),
      complexity: field("COMPLEXITY", "standard"),
      strategyArea: field("STRATEGY_AREA", "P0: Reliability"),
      description: field("DESCRIPTION", ""),
      acceptance: accIdx >= 0 ? block.slice(accIdx + "ACCEPTANCE:".length).trim() : "",
    };
  });
}

// The pipeline's own verdicts that a retry cannot change: the issue is closed, or its goal is
// already met on the base. #9060 spent four runs on an issue that was already fixed.
export const PIPELINE_VERDICT_RULE = {
  pattern:
    /✗ Stage (?:intake|build) failed: (?:issue #\d{1,10} is closed; not starting a pipeline|already done: )/,
  cls: "invalid_input",
  scope: "any",
} as const;

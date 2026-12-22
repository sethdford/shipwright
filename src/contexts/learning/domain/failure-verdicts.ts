// The pipeline's own verdicts that a retry cannot change: the issue is closed, or its goal is
// already met on the base. #9060 spent four runs on an issue that was already fixed.
const NOTHING_TO_DO = {
  pattern:
    /✗ Stage (?:intake|build) failed: (?:issue #\d{1,10} is closed; not starting a pipeline|already done: )/,
  cls: "invalid_input",
  scope: "any",
} as const;

// The line the pipeline prints below a stage that failed because the model refused the sign-in.
const SIGN_IN_REFUSED = {
  pattern: /^ {2}✗ The model refused Shipwright's sign-in/m,
  cls: "auth",
  scope: "any",
} as const;

export const PIPELINE_VERDICT_RULES = [SIGN_IN_REFUSED, NOTHING_TO_DO] as const;

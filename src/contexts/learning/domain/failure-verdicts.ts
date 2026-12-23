// The pipeline's own verdicts that a retry cannot change: the issue is closed, or its goal is
// already met on the base. #9060 spent four runs on an issue that was already fixed.
const NOTHING_TO_DO = {
  pattern:
    /✗ Stage (?:intake|build) failed: (?:issue #\d{1,10} is closed; not starting a pipeline|already done: )/,
  cls: "invalid_input",
  scope: "any",
} as const;

// The line the pipeline prints below a stage that failed because the model refused the account:
// a bad sign-in, no credit left, or a plan limit that was reached.
const ACCOUNT_REFUSED = {
  pattern: /^ {2}✗ The model refused this account/m,
  cls: "auth",
  scope: "any",
} as const;

// The line the pipeline prints when a Claude session/usage limit stopped a stage (#119): the
// daemon pauses until the window resets, then a retry can help.
const USAGE_LIMIT = {
  pattern: /^ {0,2}⏸ Claude usage limit: /m,
  cls: "transient",
  scope: "any",
} as const;

export const PIPELINE_VERDICT_RULES = [USAGE_LIMIT, ACCOUNT_REFUSED, NOTHING_TO_DO] as const;

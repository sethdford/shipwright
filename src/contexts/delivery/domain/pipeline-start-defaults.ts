/** What a pipeline run starts with before its flags are read. Pure. */
import { parseAcceptanceMode } from "./acceptance-mode";
import type { PipelineStartOptions } from "./pipeline-types";

export type MutableStart = {
  -readonly [K in keyof PipelineStartOptions]: PipelineStartOptions[K];
} & {
  completedStages: string[];
  positional: string;
};

export function defaultStart(env: Readonly<Record<string, string | undefined>>): MutableStart {
  const complexity = Number(env.INTELLIGENCE_COMPLEXITY ?? "5");
  const selfHeal = Number(env.BUILD_TEST_RETRIES ?? "2");
  const acceptanceMode = parseAcceptanceMode(env.SW_ACCEPTANCE);
  return {
    goal: "",
    issueNumber: "",
    pipelineName: "standard",
    testCmd: "",
    model: "",
    fallbackModel: env.SW_FALLBACK_MODEL ?? "sonnet",
    effort: env.SW_EFFORT_LEVEL || undefined,
    agents: 1,
    skipGates: false,
    headless: false,
    baseBranch: "main",
    reviewers: "",
    labels: "",
    noGithub: false,
    noGithubLabel: false,
    ciMode: false,
    ignoreBudget: false,
    dryRun: false,
    completedStages: [],
    fastTestCmd: "",
    selfHealRetries: Number.isInteger(selfHeal) && selfHeal >= 0 ? selfHeal : 2,
    worktree: false,
    worktreeName: "",
    slackWebhook: "",
    tdd: false,
    ...(acceptanceMode ? { acceptanceMode } : {}),
    complexity: Number.isFinite(complexity) ? complexity : 5,
    positional: "",
  };
}

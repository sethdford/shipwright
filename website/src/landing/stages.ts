// Pipeline facts for the landing page, read from the templates the CLI ships at build time,
// so the page cannot drift from the product.
import autonomous from "../../../templates/pipelines/autonomous.json";
import costAware from "../../../templates/pipelines/cost-aware.json";
import deployed from "../../../templates/pipelines/deployed.json";
import enterprise from "../../../templates/pipelines/enterprise.json";
import fast from "../../../templates/pipelines/fast.json";
import full from "../../../templates/pipelines/full.json";
import hotfix from "../../../templates/pipelines/hotfix.json";
import standard from "../../../templates/pipelines/standard.json";
import tdd from "../../../templates/pipelines/tdd.json";
import thin from "../../../templates/pipelines/thin.json";

interface RawTemplate {
  name: string;
  stages: { id: string; enabled?: boolean; gate?: string }[];
}

export interface TemplateSummary {
  id: string;
  use: string;
  /** Stage ids that run, in order. */
  runs: string[];
  /** Stage ids that wait for a person. */
  waits: string[];
}

export const STAGES: string[] = full.stages.filter((s) => s.enabled).map((s) => s.id);

const summarize = (id: string, raw: RawTemplate, use: string): TemplateSummary => {
  const on = raw.stages.filter((s) => s.enabled);
  return {
    id,
    use,
    runs: on.map((s) => s.id),
    waits: on.filter((s) => s.gate === "approve").map((s) => s.id),
  };
};

export const TEMPLATES: TemplateSummary[] = [
  summarize("thin", thin, "One agent session, then tests and a review."),
  summarize("fast", fast, "Quick fixes. Straight to a pull request."),
  summarize("hotfix", hotfix, "Urgent production fixes with little iteration."),
  summarize("cost-aware", costAware, "Budget limits and cheaper models where they do the job."),
  summarize("standard", standard, "Everyday feature work. This is the default."),
  summarize("tdd", tdd, "Tests first, then the code that passes them."),
  summarize("autonomous", autonomous, "Nobody in the loop, from issue to merge."),
  summarize("deployed", deployed, "Goes on to deploy, with one approval before it does."),
  summarize("enterprise", enterprise, "A person signs off at almost every step."),
  summarize("full", full, "Everything switched on, from intake to monitoring."),
];

/** The GitHub Actions workflow that `shipwright ci generate` writes. Pure (F1). */

interface PipelineConfig {
  readonly name: string;
  readonly stageIds: readonly string[];
}

const TEMPLATE_NAME = /^[a-z0-9][\w.-]*$/i;

/** Null when the file is not a pipeline template with a name and at least one enabled stage. */
function parsePipelineConfig(json: string): PipelineConfig | null {
  try {
    const { name, stages } = JSON.parse(json) as {
      name?: unknown;
      stages?: readonly { readonly id?: unknown; readonly enabled?: unknown }[];
    };
    const stageIds = (stages ?? [])
      .filter((stage) => stage.enabled === true && typeof stage.id === "string")
      .map((stage) => String(stage.id).trim())
      .filter((id) => /^\w+$/.test(id));
    if (typeof name !== "string" || !TEMPLATE_NAME.test(name)) return null;
    return stageIds.length > 0 ? { name, stageIds } : null;
  } catch {
    return null;
  }
}

export interface PipelineWorkflow {
  readonly workflowName: string;
  readonly version: string;
  /** `templates/ci/pipeline.yml`. */
  readonly template: string;
}

/** Fills the workflow template for one pipeline; null when the config does not describe one. */
export function generatePipelineWorkflowYaml(
  pipelineConfigJson: string,
  { workflowName, version, template }: PipelineWorkflow,
): { readonly yaml: string; readonly stageCount: number } | null {
  const config = parsePipelineConfig(pipelineConfigJson);
  if (!config) return null;
  const yaml = template
    .replaceAll("__TITLE__", `${workflowName.charAt(0).toUpperCase()}${workflowName.slice(1)}`)
    .replaceAll("__VERSION__", version)
    .replaceAll("__STAGES__", config.stageIds.join(", "))
    .replaceAll("__PIPELINE__", config.name);
  return { yaml, stageCount: config.stageIds.length };
}

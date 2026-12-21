import { err, ok, type Result } from "../../../shared/kernel/result";
import { parseTemplateAcceptance } from "./acceptance-mode";
import type { PipelineTemplate, StageDefinition, StageId } from "./pipeline-types";

export function parseTemplateJson(raw: string): Result<PipelineTemplate, string> {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== "object" || !Array.isArray(obj.stages)) {
      return err("Pipeline template must be a JSON object with a stages array");
    }
    const stages: StageDefinition[] = obj.stages
      .filter((s): s is Record<string, unknown> => typeof s === "object" && s !== null)
      .map((s) => ({
        id: String(s.id ?? "") as StageId,
        enabled: s.enabled === true,
        gate: s.gate === "approve" || s.gate === "skip" ? s.gate : "auto",
        config:
          typeof s.config === "object" && s.config !== null
            ? (s.config as Record<string, unknown>)
            : {},
      }));
    return ok({
      name: typeof obj.name === "string" ? obj.name : "unknown",
      description: typeof obj.description === "string" ? obj.description : "",
      defaults:
        typeof obj.defaults === "object" && obj.defaults !== null
          ? (obj.defaults as Record<string, unknown>)
          : {},
      stages,
      tdd: obj.tdd === true,
      ...parseTemplateAcceptance(obj.acceptance),
    });
  } catch (e) {
    return err(`Invalid pipeline template JSON: ${String(e)}`);
  }
}

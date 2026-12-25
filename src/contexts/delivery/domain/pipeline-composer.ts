/**
 * Pure dynamic pipeline composition & validation domain logic (F1).
 */

type ModelTier = "opus" | "sonnet" | "haiku";

export interface ComposedStage {
  readonly id: string;
  readonly model: ModelTier;
  readonly enabled: boolean;
}

export interface ComposedPipeline {
  readonly stages: readonly ComposedStage[];
}

/** The size in the analysis, once the application layer has read its word or number. */
type Size = "trivial" | "small" | "medium" | "large" | "xl";

interface ComposeInput {
  readonly risk?: string;
  readonly security?: boolean;
  readonly size?: Size;
}

const ITERATIONS: Readonly<Record<Size, number>> = {
  trivial: 5,
  small: 5,
  medium: 12,
  large: 25,
  xl: 25,
};

export const estimateIterations = (size: Size = "medium"): number => ITERATIONS[size];

function baseModelFor(budgetUsd: number | undefined, { size }: ComposeInput): ModelTier {
  if (budgetUsd !== undefined && budgetUsd < 3) return "haiku";
  if (size === "large" || size === "xl") return "opus";
  return "sonnet";
}

export function composePipeline(analysis: ComposeInput, budgetUsd?: number): ComposedPipeline {
  const baseModel = baseModelFor(budgetUsd, analysis);
  const stages: ComposedStage[] = [
    { id: "intake", model: "haiku", enabled: true },
    { id: "plan", model: baseModel, enabled: true },
    { id: "build", model: baseModel, enabled: true },
    { id: "test", model: "sonnet", enabled: true },
  ];
  if (analysis.security || analysis.risk === "high" || analysis.risk === "critical") {
    stages.push({ id: "security_audit", model: "sonnet", enabled: true });
  }
  stages.push(
    { id: "review", model: baseModel, enabled: true },
    { id: "pr", model: "haiku", enabled: true },
  );
  return { stages };
}

export function insertStage(
  pipeline: ComposedPipeline,
  afterId: string,
  stage: ComposedStage,
): ComposedPipeline | null {
  const idx = pipeline.stages.findIndex((s) => s.id === afterId);
  if (idx < 0) return null;
  const next = [...pipeline.stages];
  next.splice(idx + 1, 0, stage);
  return { stages: next };
}

function stepDownModel(m: ComposedStage["model"]): ComposedStage["model"] {
  if (m === "opus") return "sonnet";
  return "haiku";
}

export function downgradeModels(
  pipeline: ComposedPipeline,
  fromStageId: string,
): ComposedPipeline | null {
  const idx = pipeline.stages.findIndex((s) => s.id === fromStageId);
  if (idx < 0) return null;
  return {
    stages: pipeline.stages.map((s, i) => (i >= idx ? { ...s, model: stepDownModel(s.model) } : s)),
  };
}

const ORDER_RULES: ReadonlyArray<[string, string]> = [
  ["intake", "build"],
  ["plan", "build"],
  ["build", "test"],
  ["test", "pr"],
  ["review", "pr"],
];

export function validatePipeline(pipeline: unknown): { ok: boolean; error?: string } {
  if (!pipeline || typeof pipeline !== "object")
    return { ok: false, error: "Pipeline must be a JSON object" };
  const stages = (pipeline as { stages?: unknown }).stages;
  if (!Array.isArray(stages) || stages.length === 0) {
    return { ok: false, error: "Pipeline missing non-empty stages array" };
  }
  const indexById = new Map<string, number>();
  for (let i = 0; i < stages.length; i++) {
    const id = (stages[i] as { id?: unknown })?.id;
    if (typeof id !== "string" || !id.trim()) return { ok: false, error: `Stage ${i} missing id` };
    indexById.set(id, i);
  }
  for (const [before, after] of ORDER_RULES) {
    const a = indexById.get(before);
    const b = indexById.get(after);
    if (a !== undefined && b !== undefined && a > b) {
      return { ok: false, error: `Invalid ordering: '${before}' must precede '${after}'` };
    }
  }
  return { ok: true };
}

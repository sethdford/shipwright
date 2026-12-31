/**
 * Governed MCP Tool Catalog (F1 pure domain).
 * Exposes 21 normalized, single-purpose DDD tools spanning all Shipwright bounded contexts.
 */

export interface McpToolSpec {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

const obj = (
  properties: Record<string, unknown>,
  required: readonly string[] = [],
): Record<string, unknown> => ({
  type: "object",
  properties,
  ...(required.length > 0 ? { required } : {}),
});

export const SHIPWRIGHT_MCP_TOOLS: readonly McpToolSpec[] = [
  // Discovery (platform / integrations)
  {
    name: "shipwright_capabilities_list",
    description:
      "List normalized DDD Shipwright capabilities, side-effect classes, CLI routes, and MCP tool bindings.",
    inputSchema: obj({
      domain: { type: "string" },
      mcpOnly: { type: "boolean" },
    }),
  },
  // Intelligence
  {
    name: "shipwright_model_route",
    description:
      "Select the highest-ROI provider and model for a pipeline stage and complexity tier.",
    inputSchema: obj(
      {
        stage: { type: "string", enum: ["triage", "plan", "build", "test", "review", "redteam"] },
        tier: { type: "string", enum: ["S", "M", "L", "XL"] },
        providers: { type: "array", items: { type: "string" } },
      },
      ["stage"],
    ),
  },
  {
    name: "shipwright_cross_family_review_plan",
    description: "Select an independent model family to adversarially review a candidate patch.",
    inputSchema: obj(
      {
        authorProvider: { type: "string", enum: ["anthropic", "openai", "google", "local"] },
        providers: { type: "array", items: { type: "string" } },
      },
      ["authorProvider"],
    ),
  },
  {
    name: "shipwright_algo_evolve",
    description:
      "Run AlphaEvolve behavioral-equivalence selection across candidate algorithm variants.",
    inputSchema: obj(
      {
        baselineMs: { type: "number" },
        candidateMs: { type: "number" },
        mismatchCount: { type: "number" },
        checkedCases: { type: "number" },
      },
      ["baselineMs", "candidateMs", "mismatchCount", "checkedCases"],
    ),
  },
  // Planning
  {
    name: "shipwright_spec_check",
    description:
      "Evaluate a specification document for ambiguity, unresolved placeholders, and testable criteria.",
    inputSchema: obj({ text: { type: "string" } }, ["text"]),
  },
  // Teams
  // Quality
  {
    name: "shipwright_redteam_scan",
    description:
      "Run static adversarial pattern scan on a unified diff before exploit-gated PoC verification.",
    inputSchema: obj({ diff: { type: "string" } }, ["diff"]),
  },
  // Governance
  // Delivery
  {
    name: "shipwright_trust_tier",
    description: "Classify diff paths into Shipwright SLSA/in-toto risk tiers (T0-T3).",
    inputSchema: obj(
      {
        files: { type: "array", items: { type: "string" } },
        linesChanged: {
          type: "number",
          description: "Lines added plus removed, without the lines added to test files.",
        },
        signed: { type: "boolean" },
      },
      ["files", "linesChanged"],
    ),
  },
  // Observability & Learning
  {
    name: "shipwright_exp_graph_query",
    description:
      "Query the anti-inflation SHA-256 code-invalidated ExpGraph for active positive-lift portable lessons.",
    inputSchema: obj(
      {
        nodes: { type: "array", items: { type: "object" } },
        targetFile: { type: "string" },
        changedFiles: { type: "object" },
        symbols: { type: "array", items: { type: "string" } },
      },
      ["nodes", "targetFile"],
    ),
  },
];

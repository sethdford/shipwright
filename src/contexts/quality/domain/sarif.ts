/**
 * SARIF 2.1.0 Exporter for GitHub Code Scanning (`products/specguard-pro` in `sethdford/ai-research`).
 * Pure F1 domain module converting polyglot SpecGuard, SatisFix, PCC, and Z3 findings into
 * standard OASIS SARIF 2.1.0 JSON (`github/codeql-action/upload-sarif` compatible).
 */

export type SarifLevel = "error" | "warning" | "note";

export interface SarifFindingInput {
  readonly ruleId: string;
  readonly level: SarifLevel;
  readonly message: string;
  readonly uri: string;
  readonly line?: number;
}

export interface SarifRuleDescriptor {
  readonly id: string;
  readonly shortDescription: { readonly text: string };
}

export interface SarifResultEntry {
  readonly ruleId: string;
  readonly level: SarifLevel;
  readonly message: { readonly text: string };
  readonly locations: ReadonlyArray<{
    readonly physicalLocation: {
      readonly artifactLocation: { readonly uri: string };
      readonly region: { readonly startLine: number };
    };
  }>;
}

export interface SarifLog210 {
  readonly $schema: string;
  readonly version: "2.1.0";
  readonly runs: ReadonlyArray<{
    readonly tool: {
      readonly driver: {
        readonly name: string;
        readonly version: string;
        readonly informationUri: string;
        readonly rules: readonly SarifRuleDescriptor[];
      };
    };
    readonly results: readonly SarifResultEntry[];
  }>;
}

const SARIF_SCHEMA =
  "https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json";

function toSarifResult(f: SarifFindingInput): SarifResultEntry {
  return {
    ruleId: f.ruleId,
    level: f.level,
    message: { text: f.message },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: f.uri || "unknown" },
          region: { startLine: Math.max(1, f.line ?? 1) },
        },
      },
    ],
  };
}

/** Builds a valid OASIS SARIF 2.1.0 document from normalized findings. */
export function buildSarifLog(
  toolName: string,
  findings: readonly SarifFindingInput[],
  version = "7.0.1",
): SarifLog210 {
  const ruleMap = new Map<string, SarifRuleDescriptor>();
  for (const f of findings) {
    if (!ruleMap.has(f.ruleId)) {
      ruleMap.set(f.ruleId, { id: f.ruleId, shortDescription: { text: f.message.slice(0, 120) } });
    }
  }
  return {
    $schema: SARIF_SCHEMA,
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: toolName,
            version,
            informationUri: "https://github.com/sethdford/shipwright",
            rules: [...ruleMap.values()],
          },
        },
        results: findings.map(toSarifResult),
      },
    ],
  };
}

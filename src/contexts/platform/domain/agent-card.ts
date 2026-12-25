import { trimEndChars } from "../../../shared/kernel/text";

/** Pure Google / Linux Foundation A2A v1.0 Protocol Agent Card generator (`shipwright agent-card`, F1). */

export interface A2ASkill {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly inputModes: readonly string[];
  readonly outputModes: readonly string[];
}

export interface A2AAgentCard {
  readonly protocolVersion: "1.0.0";
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly url: string;
  readonly rpcEndpoint: string;
  readonly provider: {
    readonly organization: string;
    readonly url: string;
  };
  readonly capabilities: {
    readonly streaming: boolean;
    readonly pushNotifications: boolean;
    readonly stateTransitionHistory: boolean;
    readonly fencedSideEffects: boolean;
    readonly sandboxedExecution: boolean;
    readonly signedAttestations: boolean;
  };
  readonly authentication: {
    readonly schemes: readonly string[];
  };
  readonly defaultInputModes: readonly string[];
  readonly defaultOutputModes: readonly string[];
  readonly skills: readonly A2ASkill[];
}

/** What `POST /a2a` on the dashboard answers. The gates of the pipeline are no skills of their own. */
const DEFAULT_SKILLS: readonly A2ASkill[] = [
  {
    id: "autonomous-pipeline",
    name: "Durable Delivery Pipeline",
    description:
      "Files the text as an issue and builds it: plan, sandboxed build, tests, mutation gate, exploit-gated redteam and a pull request with a signed receipt.",
    tags: ["delivery", "autonomous"],
    inputModes: ["text/plain", "text/markdown"],
    outputModes: ["application/json"],
  },
  {
    id: "spec-check",
    name: "Pre-Code Specification Verifier",
    description:
      "Finds contradictions, vague qualifiers and missing acceptance criteria in a text before anyone builds it.",
    tags: ["planning", "verification"],
    inputModes: ["text/plain", "text/markdown"],
    outputModes: ["application/json"],
  },
  {
    id: "model-roi",
    name: "Per-Model ROI & Risk Attribution",
    description:
      "Tells cost per merged PR, first-pass merge rate, rework rate and mutation kill score by model, for the number of days in the text.",
    tags: ["observability", "roi"],
    inputModes: ["text/plain"],
    outputModes: ["application/json"],
  },
];

export function buildAgentCard(opts: {
  readonly version: string;
  readonly url?: string;
}): A2AAgentCard {
  const baseUrl = trimEndChars(opts.url ?? "http://127.0.0.1:8767", "/");
  return {
    protocolVersion: "1.0.0",
    name: "Shipwright Autonomous Software Factory",
    description:
      "Crash-safe, sandboxed, verification-first autonomous engineering factory with SLSA signed attestations, exploit-gated security, DST-verified durability, diff-scoped mutation testing, and per-model ROI attribution.",
    version: opts.version,
    url: baseUrl,
    rpcEndpoint: `${baseUrl}/a2a`,
    provider: {
      organization: "Shipwright",
      url: "https://github.com/sethdford/shipwright",
    },
    capabilities: {
      streaming: true,
      pushNotifications: false,
      stateTransitionHistory: true,
      fencedSideEffects: true,
      sandboxedExecution: true,
      signedAttestations: true,
    },
    authentication: {
      schemes: ["bearer"],
    },
    defaultInputModes: ["application/json", "text/plain"],
    defaultOutputModes: ["application/json", "text/markdown"],
    skills: DEFAULT_SKILLS,
  };
}

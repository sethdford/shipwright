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

const DEFAULT_SKILLS: readonly A2ASkill[] = [
  {
    id: "spec-check",
    name: "Pre-Code Specification Verifier & Property Synthesizer",
    description:
      "Detects contradictions, vague qualifiers, and missing acceptance criteria and synthesizes Bun property tests before build tokens are spent.",
    tags: ["planning", "verification", "properties"],
    inputModes: ["text/plain", "text/markdown"],
    outputModes: ["application/json", "text/plain"],
  },
  {
    id: "triage-and-decompose",
    name: "Issue Triage & Parallel Task DAG Planner",
    description:
      "Scores complexity/risk, recommends team topology, and decomposes issues into parallel file-isolated subtasks.",
    tags: ["planning", "triage", "dag"],
    inputModes: ["application/json", "text/markdown"],
    outputModes: ["application/json"],
  },
  {
    id: "autonomous-pipeline",
    name: "Durable End-to-End Delivery Pipeline",
    description:
      "Executes plan, sandboxed build, test, mutation gate, exploit-gated redteam, live app proof, and fenced PR handoff.",
    tags: ["delivery", "autonomous", "ci"],
    inputModes: ["application/json"],
    outputModes: ["application/json", "text/markdown"],
  },
  {
    id: "mutate",
    name: "Diff-Scoped Mutation Testing Gate",
    description:
      "Injects surgical faults on changed lines only to verify tests catch real regressions.",
    tags: ["quality", "mutation-testing", "verification"],
    inputModes: ["text/x-diff", "application/json"],
    outputModes: ["application/json"],
  },
  {
    id: "diff-verify",
    name: "Differential Behavior Prover",
    description:
      "Runs deterministic probes against isolated base worktree vs head to prove behavioral equivalence.",
    tags: ["quality", "differential-testing"],
    inputModes: ["application/json"],
    outputModes: ["application/json"],
  },
  {
    id: "trust-attestation",
    name: "SLSA/in-toto Signed ProofReceipt & 3-Tier Auto-Merge Gate",
    description:
      "Signs ProofReceipts with Ed25519/HMAC-SHA256 and classifies PRs into Tier 0 auto-merge, Tier 1 spec sign-off, or Tier 2 full review.",
    tags: ["delivery", "attestation", "slsa", "trust"],
    inputModes: ["application/json"],
    outputModes: ["application/json"],
  },
  {
    id: "exploit-redteam",
    name: "Exploit-Gated Security Verifier & MCP Supply-Chain Pinning",
    description:
      "Confirms security threats via sandboxed PoC execution (zero false positives) and verifies SHA-256 pins on skills/MCP configs.",
    tags: ["security", "redteam", "supply-chain"],
    inputModes: ["text/x-diff", "application/json"],
    outputModes: ["application/json"],
  },
  {
    id: "model-roi",
    name: "Per-Model ROI & Risk Attribution",
    description:
      "Attributes cost per merged PR, first-pass merge rate, rework rate, and mutation kill score by model.",
    tags: ["observability", "economics", "roi"],
    inputModes: ["application/json"],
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

export {
  type AcceptancePorts,
  loadManifest,
  type Materialized,
  materialize,
  type RedReport,
  type RunOptions,
  type TestRun,
  verifyRed,
} from "./application/acceptance";
export { runDecompose } from "./application/decompose";
export {
  type GreenReport,
  type IntegrityMode,
  type LockResult,
  lockTests,
  verifyGreen,
} from "./application/gate";
export { type LeadIO, runLead } from "./application/lead";
export { type PmIO, runPm } from "./application/pm";
export { runSpecCheck, type SpecCheckIO } from "./application/spec-check";
export * from "./application/spec-compile";
export * from "./application/spec-probe-cli";
export * from "./application/spec-repair-cli";
export * from "./application/spec-vir";
export { runStrategic, type StrategicIO } from "./application/strategic";
export { runTriage, type TriageRunOutcome } from "./application/triage";
export { extractBlocks, MANIFEST_LABEL, parseAnswer } from "./domain/agent-output";
export * from "./domain/ai-lead";
export * from "./domain/autospec-fix";
export * from "./domain/claim-gate-b1-b8";
export {
  analyzeCriticalPath,
  type CriticalPathResult,
  type DecomposeAnalysis,
  type DecomposeCommandRequest,
  type DecomposeRunOutcome,
  type DecomposeSubtask,
  type ExecutionWave,
  parseDecomposeAnalysis,
  parseDecomposeArgs,
  renderDecomposeHelp,
  type TopoSortResult,
  topoSortSubtasks,
  validateDecomposeDag,
  visualizeDecomposeDag,
} from "./domain/decompose";
export { checkIntegrity, type FileChange, parseDiff, type Violation } from "./domain/integrity";
export { type AcceptanceLock, parseLock } from "./domain/lock";
export { type AcceptanceManifest, MANIFEST_LIMITS, parseManifest } from "./domain/manifest";
export {
  buildPmAnalysis,
  isStrategicCooldownActive,
  orchestratePmStages,
  type PmIssueAnalysis,
  type PmStagePlan,
  type PmTeamPlan,
  parseStrategicProposals,
  recommendPmTeam,
  type StrategicParsedIssue,
} from "./domain/pm-planner";
export {
  chooseTemplate,
  deriveTemplate,
  type RunTemplate,
  renderRun,
  templateHelperPaths,
  templateProblem,
} from "./domain/run-command";
export { greenVerdict, REASON_HELP, type RunVerdict, redVerdict } from "./domain/run-verdict";
export * from "./domain/sgvr-clarity";
export * from "./domain/spec-compiler";
export * from "./domain/spec-compiler-relational";
export * from "./domain/spec-diff";
export * from "./domain/spec-faithfulness";
export * from "./domain/spec-properties";
export * from "./domain/spec-satisficing";
export {
  parseSpecCheckArgs,
  type SpecCheckArgs,
  type SpecFinding,
  type SpecFindingKind,
  type SpecSeverity,
  type SpecVerificationReport,
  verifySpec,
} from "./domain/spec-verify";
export { renderSpecCheckHelp, renderSpecReport } from "./domain/spec-verify-render";
export {
  RUN_BUDGET_USD,
  type RunCost,
  SPLIT_BUDGET_USD,
  SPLIT_LABELS,
  type SplitIssue,
} from "./domain/split";
export * from "./domain/statement-probe";
export { isTestPath, testPathProblem } from "./domain/test-path";
export {
  analyzeComplexity,
  analyzeEffort,
  analyzeIssue,
  analyzeRisk,
  analyzeType,
  type PrioritizedIssue,
  prioritizeIssues,
  recommendTeamHeuristic,
  suggestLabels,
  summarizeTriageReport,
  type TriageAnalysis,
  type TriageCommandRequest,
  type TriageComplexity,
  type TriageEffort,
  type TriageIssue,
  type TriageReportSummary,
  type TriageRisk,
  type TriageTeamRecommendation,
  type TriageType,
} from "./domain/triage";
export {
  parseTriageArgs,
  renderPrioritizeOutput,
  renderTriageHelp,
  renderTriageReport,
} from "./domain/triage-render";
export * from "./domain/verification-ir";
export type {
  AcceptanceWorkspace,
  ArtifactStore,
  DecomposePort,
  TestExecutor,
  TriagePort,
} from "./ports";
export type { SplitPort } from "./split-ports";

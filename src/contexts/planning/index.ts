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
export { cutGoal, type GoalCut } from "./application/decompose-analysis";
export {
  type GreenReport,
  type IntegrityMode,
  type LockResult,
  lockTests,
  verifyGreen,
} from "./application/gate";
export { runSpecCheck, type SpecCheckIO } from "./application/spec-check";
export { runStrategic, type StrategicIO } from "./application/strategic";
export { extractBlocks, MANIFEST_LABEL, parseAnswer } from "./domain/agent-output";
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
  chooseTemplate,
  deriveTemplate,
  type RunTemplate,
  renderRun,
  templateHelperPaths,
  templateProblem,
  testsManyPackages,
} from "./domain/run-command";
export { greenVerdict, REASON_HELP, type RunVerdict, redVerdict } from "./domain/run-verdict";
export * from "./domain/sgvr-clarity";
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
export { MAX_OPEN_STRATEGIC, STRATEGIC_LABEL } from "./domain/strategic";
export { parseStrategicProposals, type StrategicParsedIssue } from "./domain/strategic-proposals";
export { testPathProblem } from "./domain/test-path";
export type {
  AcceptanceWorkspace,
  ArtifactStore,
  BacklogIssue,
  BacklogPort,
  DecomposePort,
  TestExecutor,
} from "./ports";
export type { SplitPort } from "./split-ports";
export type * from "./strategic-ports";

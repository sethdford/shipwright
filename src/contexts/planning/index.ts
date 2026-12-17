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
export { type DecomposeRunOutcome, runDecompose } from "./application/decompose";
export {
  type GreenReport,
  type IntegrityMode,
  type LockResult,
  lockTests,
  verifyGreen,
} from "./application/gate";
export { extractBlocks, MANIFEST_LABEL, parseAnswer } from "./domain/agent-output";
export {
  analyzeCriticalPath,
  type CriticalPathResult,
  type DecomposeAnalysis,
  type DecomposeCommandRequest,
  type DecomposeSubtask,
  type ExecutionWave,
  mockDecomposeAnalysis,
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
} from "./domain/run-command";
export { greenVerdict, REASON_HELP, type RunVerdict, redVerdict } from "./domain/run-verdict";
export { isTestPath, testPathProblem } from "./domain/test-path";
export type { AcceptanceWorkspace, ArtifactStore, DecomposePort, TestExecutor } from "./ports";

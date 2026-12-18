export { type MineRequest, type MineResult, mineHoldout } from "./application/bench/mine";
export { type BenchReport, buildBenchReport, type TaskLine } from "./application/bench/report";
export { type RunRequest, type RunSummary, runBenchmark } from "./application/bench/run";
export { type OracleCheck, oracleOk, validateTask } from "./application/bench/validate";
export { CANDIDATE_TITLE, candidateVerifier } from "./application/candidate-verifier";
export {
  CRITIC_CHECKS,
  CRITIC_INSTRUCTIONS,
  type CriticResult,
  runCritic,
} from "./application/critic";
export { runDiffVerify } from "./application/diff-verify";
export {
  compareEval,
  type EvalSummary,
  type RatchetReport,
  summarizeEval,
} from "./application/eval";
export { runEvidence } from "./application/evidence";
export type { EvidenceIO } from "./application/evidence-collectors";
export {
  type HoldoutEvalReport,
  type HoldoutEvalRequest,
  type PairedRatchetRequest,
  type PairedRatchetRunReport,
  runHoldoutEval,
  runPairedHoldoutRatchet,
} from "./application/holdout-harness";
export { runMutate } from "./application/mutate";
export { type ProofReport, type ProofRequest, runProof } from "./application/proof";
export { type RegressionIO, runRegression } from "./application/regression";
export { type ReviewRerunIO, runReviewRerun } from "./application/review-rerun";
export { buildScorecard, type ScorecardReport } from "./application/scorecard";
export type { LabelSummary } from "./application/verifier-labels";
export {
  type CandidateRequest,
  type ScoreReport,
  type ScoreRequest,
  scoreCandidate,
  scoreChange,
} from "./application/verifier-score";
export {
  readVerifier,
  type TrainedExample,
  type TrainingReport,
  type TrainOptions,
  trainVerifier,
} from "./application/verifier-train";
export type { DiffVerifyIO, DiffVerifyPort } from "./diff-verify-ports";
export * from "./domain/bench";
export type { Calibration } from "./domain/calibration";
export {
  type ChangeSignals,
  type ChangeSummary,
  extractFeatures,
  FEATURES,
  type Feature,
  type FeatureVector,
  type FileChange,
  NO_SIGNALS,
} from "./domain/change-features";
export {
  type BudgetCaps,
  type BudgetReservation,
  type CiUsage,
  type CostLedgerEntry,
  DEFAULT_EVAL_CAPS,
  effectiveEntries,
  isoWeekStartMs,
  makeReservedEntry,
  reconcileCostEntry,
  reserveInvocationBudget,
  sumRunSpend,
  sumWeekSpend,
} from "./domain/ci-cost";
export {
  measureSurvival,
  parseAddedLines,
  SURVIVAL_RULE,
  type SurvivalInput,
  type SurvivalSample,
} from "./domain/code-survival";
export {
  compareProbeRuns,
  type DiffCompareOptions,
  type DiffVerifyArgs,
  type DiffVerifyReport,
  normalizeOutput,
  type ProbeRunOutput,
  parseDiffVerifyArgs,
  renderDiffVerifyHelp,
  renderDiffVerifyReport,
} from "./domain/diff-verify";
export { type EvalResults, type EvalRun, parseEvalResults, scoreRuns } from "./domain/eval-results";
export {
  type ArtifactManifestEntry,
  computeQualityScore,
  type EvidenceCollectorSpec,
  type EvidenceCollectorType,
  type EvidenceCommand,
  type EvidenceManifest,
  type EvidencePolicy,
  type EvidenceRecord,
  evaluateAssertions,
  generateFileMutations,
  isValidJson,
  type ManifestCollectorEntry,
  parseEvidenceArgs,
  parseEvidencePolicy,
  parseJsonObject,
  serializeJson,
} from "./domain/evidence";
export {
  renderEvidenceHelp,
  renderEvidenceStatus,
  renderEvidenceTypes,
} from "./domain/evidence-render";
export {
  DEFAULT_FACTORY_EVAL_POLICY,
  type FactoryEvalCaseRun,
  type FactoryEvalGateReport,
  type FactoryEvalMetrics,
  type FactoryEvalPolicy,
  gateFactoryEval,
  renderFactoryEvalMarkdown,
  summarizeFactoryEval,
} from "./domain/factory-eval";
export {
  checkHoldoutIsolation,
  checkPolicyEvaluable,
  HOLDOUT_SPLITS,
  HOLDOUT_TIERS,
  type HoldoutCase,
  type HoldoutDifficulty,
  type HoldoutManifest,
  type HoldoutScenario,
  type HoldoutSplit,
  type IsolationCheck,
  type PolicyEvaluability,
  PROTECTED_PATHS,
  parseHoldoutManifest,
  type ScenarioOutcome,
  scoreSatisfaction,
  stratifiedSample,
  touchesProtectedPath,
} from "./domain/holdout-corpus";
export {
  decorrelatedJudgeModel,
  isDecorrelated,
  type SwappedPair,
  swappedPositions,
} from "./domain/judge-decorrelation";
export {
  applyMutantToContent,
  generateMutantsForFile,
  isMutableSourceFile,
  type MutantOutcome,
  type MutantSpec,
  type MutantStatus,
  type MutateArgs,
  type MutationOperator,
  type MutationReport,
  parseChangedLinesByFile,
  parseMutationArgs,
  renderMutationHelp,
  renderMutationReport,
  summarizeMutationRun,
} from "./domain/mutation";
export { DEFAULT_LABELS, type LabelConfig } from "./domain/outcome-labels";
export { choose, passHatK } from "./domain/pass-k";
export {
  type CliRun,
  type Flow,
  isAllowedHostPattern,
  NO_CONFIG,
  PROOF_LIMITS,
  type ProofConfig,
  parseProofConfig,
  type Step,
} from "./domain/proof/config";
export { type AppProfile, detectApp, MARKER_FILES, type RepoFacts } from "./domain/proof/detect";
export { type ProofPlan, planProof, type WebPlan } from "./domain/proof/plan";
export { redact } from "./domain/proof/redact";
export { PROOF_MARKER, renderProofSection } from "./domain/proof/render";
export type {
  Capture,
  CliResult,
  FlowResult,
  HttpError,
  ProofMode,
  ProofVerdict,
  StepOutcome,
  WebResult,
} from "./domain/proof/result";
export {
  type CaseScore,
  decideRatchet,
  median,
  minWinsForSuperiority,
  NO_VETOES,
  RATCHET_RULE,
  type RatchetVerdict,
  signTestP,
  type Vetoes,
} from "./domain/ratchet";
export {
  DEFAULT_THRESHOLDS,
  type RegressionMetrics,
  type RegressionThresholds,
} from "./domain/regression";
export { DEFAULT_RERUN_MARKER } from "./domain/review-rerun";
export type { ScoreRecord } from "./domain/score-log";
export {
  computeScorecard,
  DEFAULT_SCORECARD,
  isTestRun,
  type PullCommit,
  type PullRecord,
  pullsNeedingCommits,
  type Scorecard,
  type ScorecardConfig,
} from "./domain/scorecard";
export { PRIOR_MODEL, predict, type VerifierModel } from "./domain/verifier-model";
export {
  type Decision,
  type Evidence,
  GATE_RULE,
  NO_EVIDENCE,
  type Verdict,
  type VerifierMode,
} from "./domain/verifier-policy";
export type {
  CaseExecutionResult,
  CiCostStore,
  EvalCaseExecutor,
  EvalHarnessPorts,
  HoldoutCorpusStore,
} from "./eval-ports";
export type {
  CapturedArtifactInfo,
  EvidenceHttpRequest,
  EvidenceHttpResponse,
  EvidencePort,
  EvidenceShellResult,
} from "./evidence-ports";
export type { MutationIO, MutationPort, MutationTestResult } from "./mutation-ports";
export type {
  ArmOutcome,
  ArmRunner,
  BenchFactory,
  BenchGrader,
  BenchPorts,
  BenchStore,
  BenchWorkspaces,
  ClosedPulls,
  HoldoutSource,
  LocalChange,
  PullFiles,
  QualityPorts,
  ScoreLog,
  SpendSource,
  StoredVerifier,
  SurvivalSource,
  VerifierPorts,
  VerifierStore,
} from "./ports";
export type {
  AppLauncher,
  BrowseRequest,
  BrowserDriver,
  CliExecutor,
  ProofArtifacts,
  ProofFile,
  ProofPorts,
  ProofPublisher,
  ProofRepo,
  RunningApp,
  StartOutcome,
  StartRequest,
} from "./proof-ports";
export type { BaselineHistoryEntry, RegressionPort } from "./regression-ports";
export type { ReviewCheckRun, ReviewRerunPort } from "./review-rerun-ports";

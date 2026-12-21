export { type ArchitectureIO, runArchitecture } from "./application/architecture";
export { type MineRequest, type MineResult, mineHoldout } from "./application/bench/mine";
export { type BenchReport, buildBenchReport, type TaskLine } from "./application/bench/report";
export { type RunRequest, type RunSummary, runBenchmark } from "./application/bench/run";
export { type OracleCheck, oracleOk, validateTask } from "./application/bench/validate";
export * from "./application/binary-verifier-cli";
export * from "./application/bitvec-cli";
export {
  type BrowserHttpProbePort,
  type BrowserHttpProbeResult,
  type BrowserProofIO,
  runBrowserProof,
} from "./application/browser-proof";
export { CANDIDATE_TITLE, candidateVerifier } from "./application/candidate-verifier";
export {
  CRITIC_CHECKS,
  CRITIC_INSTRUCTIONS,
  type CriticResult,
  runCritic,
} from "./application/critic";
export { runDiffVerify } from "./application/diff-verify";
export * from "./application/dual-kernel-cli";
export {
  compareEval,
  type EvalSummary,
  type RatchetReport,
  summarizeEval,
} from "./application/eval";
export * from "./application/eval-mine";
export * from "./application/eval-run";
export { runEvidence } from "./application/evidence";
export type { EvidenceIO } from "./application/evidence-collectors";
export * from "./application/fuzz";
export {
  type HoldoutEvalReport,
  type HoldoutEvalRequest,
  type PairedRatchetRequest,
  type PairedRatchetRunReport,
  runHoldoutEval,
  runPairedHoldoutRatchet,
} from "./application/holdout-harness";
export * from "./application/lean-prover-cli";
export { runMutate } from "./application/mutate";
export { type OversightIO, type OversightPort, runOversight } from "./application/oversight";
export {
  handleCveProveMode,
  handleSpecLockMode,
  runPatchGuardProof,
} from "./application/patch-guard";
export * from "./application/pcc";
export { type ProofReport, type ProofRequest, runProof } from "./application/proof";
export { type ProveIO, runProve } from "./application/prove";
export { type RedteamIO, runRedteam } from "./application/redteam";
export { type RegressionIO, runRegression } from "./application/regression";
export { type ReviewRerunIO, runReviewRerun } from "./application/review-rerun";
export * from "./application/satisfix";
export { buildScorecard, type ScorecardReport } from "./application/scorecard";
export { runSynthesizedProof } from "./application/spec-synth";
export * from "./application/tcb-kernel-cli";
export { runTestgen, type TestgenIO, type TestgenPort } from "./application/testgen";
export * from "./application/verifier-audit";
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
export type { ArchitecturePort } from "./architecture-ports";
export type { DiffVerifyIO, DiffVerifyPort } from "./diff-verify-ports";
export type { ArchitectureModel, ArchitectureViolation, RepoSnapshot } from "./domain/architecture";
export * from "./domain/bench";
export * from "./domain/binary-verifier";
export * from "./domain/bitvec-prover";
export * from "./domain/browser-proof";
export type { Calibration } from "./domain/calibration";
export * from "./domain/change-features";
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
export { headerPath } from "./domain/diff-paths";
export * from "./domain/diff-verify";
export * from "./domain/dual-kernel-lrat";
export * from "./domain/eval-miner";
export { type EvalResults, type EvalRun, parseEvalResults, scoreRuns } from "./domain/eval-results";
export * from "./domain/eval-runner";
export * from "./domain/evidence";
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
  BUILTIN_OBLIGATIONS,
  compileBuiltinObligations,
  extractObligationsFromText,
  type FormalObligation,
  type FormalProofCertificate,
  type FormalProofVerdict,
  parseZ3Output,
  summarizeCertificate,
} from "./domain/formal-prover";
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
export * from "./domain/lean-prover";
export * from "./domain/mutation";
export { DEFAULT_LABELS, type LabelConfig } from "./domain/outcome-labels";
export {
  DEFAULT_OVERSIGHT_CONFIG,
  DEFAULT_OVERSIGHT_MEMBERS,
  type OversightConfig,
  type OversightMember,
  type OversightReviewRecord,
  parseReviewSubmission,
  renderOversightHelp,
  renderOversightHistory,
  renderOversightMembers,
  renderOversightStats,
} from "./domain/oversight";
export { choose, passHatK } from "./domain/pass-k";
export * from "./domain/patch-guard";
export * from "./domain/pcc-kernel";
export * from "./domain/polyglot-specguard";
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
export * from "./domain/proofglass-taint";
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
export * from "./domain/rattle-prover";
export * from "./domain/redteam";
export {
  DEFAULT_THRESHOLDS,
  type RegressionMetrics,
  type RegressionThresholds,
} from "./domain/regression";
export { DEFAULT_RERUN_MARKER } from "./domain/review-rerun";
export * from "./domain/sarif";
export * from "./domain/satisfix";
export * from "./domain/schwarz-repair";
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
export * from "./domain/spec-lock";
export {
  type ExtractedFunctionSpec,
  type ExtractedParam,
  extractFunctionSpecs,
  type ProofSearchNode,
  refineObligationFromCounterexample,
  type SynthesizedProofReport,
  type SynthesizedSpecBundle,
  synthesizeSpecsForSource,
} from "./domain/spec-synth";
export * from "./domain/supply-chain";
export * from "./domain/swe-fuzz";
export * from "./domain/symbolic-explorer";
export * from "./domain/tcb-kernel";
export {
  analyzeFileCoverage,
  type CoverageReport,
  extractFunctionNames,
  renderCoverageHuman,
  renderTestgenHelp,
  scoreTestQuality,
  type TestQualityScore,
} from "./domain/testgen";
export * from "./domain/verifier-audit";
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
export type * from "./ports";
export type * from "./proof-ports";
export type { RedteamPort } from "./redteam-ports";
export type { BaselineHistoryEntry, RegressionPort } from "./regression-ports";
export type { ReviewCheckRun, ReviewRerunPort } from "./review-rerun-ports";

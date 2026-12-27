export { type ClassifyInput, type ClassifyResult, classifyAndDecide } from "./application/classify";
export { type DiscoveryIO, runDiscovery } from "./application/discovery";
export {
  buildObservedCrossBackboneEvals,
  type EvolveHarnessDeps,
  type EvolveHarnessIO,
  inferBackboneFamily,
  type PersistedMgmArchive,
  runEvolveHarness,
} from "./application/evolve-harness";
export * from "./application/exp-graph-cli";
export { type FeedbackIO, runFeedback } from "./application/feedback";
export { runMemory } from "./application/memory";
export type { MemoryRunOutcome } from "./application/memory-outcome";
export { memoryView } from "./application/memory-view";
export { type OptimizeIO, type OptimizeStore, runOptimize } from "./application/optimize";
export * from "./application/ouroboros-cli";
export { type RetroIO, type RetroStore, runRetro } from "./application/retro";
export {
  type EarlierRetro,
  fileRetroCauses,
  MAX_FILED_PER_RUN,
  MAX_OPEN_RETRO,
  RETRO_LABELS,
  type RetroFilePorts,
} from "./application/retro-file";
export * from "./application/rule-evolve-cli";
export * from "./application/run-lessons";
export {
  type PersistedDomainCurriculum,
  type PersistedSelfPlayState,
  runSelfPlay,
  type SelfPlayDeps,
  type SelfPlayIO,
} from "./application/self-play";
export * from "./application/skill-rot-cli";
export * from "./application/workflow-crystallizer-cli";
export {
  type ConsumptionRecord,
  computeDiscoveryConfidence,
  type DiscoveryEntry,
  patternsOverlap,
  prioritizeDiscovery,
} from "./domain/discovery";
export * from "./domain/exp-graph";
export {
  classifyFailure,
  FAILURE_CLASSES,
  type FailureClass,
  type FailureEvidence,
  failureFingerprint,
} from "./domain/failure";
export {
  buildFailureGraph,
  type FailureGraphEvent,
  type FailureGraphReport,
  type FailureNode,
  renderFailureGraph,
  type SkillCompilationCandidate,
} from "./domain/failure-graph";
export * from "./domain/fdr-calibration";
export { normalizeErrorLine } from "./domain/fingerprint";
export {
  computeParetoFrontier,
  evolveHarness,
  type HarnessEvolveReport,
  type HarnessMutationCategory,
  type HarnessMutationProposal,
  type HarnessObjectiveVector,
  type HarnessRunSample,
  proposeHarnessMutations,
} from "./domain/harness-evolve";
export {
  type EvolveHarnessArgs,
  parseEvolveHarnessArgs,
  renderEvolveHarnessHelp,
  renderHarnessEvolveReport,
} from "./domain/harness-evolve-render";
export * from "./domain/last-attempt";
export * from "./domain/lesson-trial";
export {
  decayMemoryEntries,
  emptyRepoMemory,
  type FailureMemoryEntry,
  type GlobalMemorySnapshot,
  type MemoryDecision,
  type ProjectPatterns,
  promoteGlobalPatterns,
  type RepoMemorySnapshot,
  recordFixOutcome,
  upsertFailureEntry,
} from "./domain/memory";
export {
  detectProjectPatterns,
  extractArtifactsLearnings,
} from "./domain/memory-analysis";
export {
  type MemoryCommandRequest,
  parseMemoryArgs,
  renderGlobalMemoryShow,
  renderMemoryHelp,
  renderMemoryInject,
  renderMemoryShow,
  renderMemoryStats,
} from "./domain/memory-render";
export {
  applyExecutedScores,
  type CrossBackboneEval,
  crossLineageHybridize,
  type MgmEvolutionReport,
  reactionNormMutate,
  renderMgmEvolutionReport,
  runMgmEvolutionCycle,
  type ScaffoldGenome,
  selectArchiveParents,
  type TrajectoryFailure,
  type TransferVerdict,
  verifyCrossBackboneTransfer,
} from "./domain/mgm-evolve";
export {
  analyzeContextEfficiency,
  type ContextEfficiencyReport,
  computeIterationModel,
  computeTemplateWeights,
  type IterationModelPayload,
  type OutcomeRecord,
  outcomesOfRuns,
  parsePipelineStateOutcome,
  renderOptimizeHelp,
  renderOptimizeReport,
  type TemplateWeightsPayload,
} from "./domain/optimize";
export * from "./domain/ouroboros-evolver";
export {
  extractLessonFromFeedback,
  type FactoryLesson,
  type FeedbackKind,
  lessonFingerprint,
  mergeFactoryLessons,
  type PostMergeFeedback,
  renderLessonsPromptSection,
  retrieveRelevantLessons,
} from "./domain/postmortem-memory";
export {
  analyzeSprintEvents,
  generateImprovementActions,
  type RetroEvent,
  renderRetroActions,
  renderRetroHelp,
  renderRetroHistory,
  renderRetroSummary,
  type SprintAnalysis,
} from "./domain/retro";
export {
  type Attempt,
  DEFAULT_RETRY_POLICY,
  decideRetry,
  parseAttempts,
  type RetryDecision,
  type RetryPolicy,
} from "./domain/retry";
export * from "./domain/rule-evolve";
export * from "./domain/run-lessons";
export * from "./domain/run-patterns";
export { type RetroCause, renderRetroIssue, retroIssueFacts } from "./domain/run-retro";
export * from "./domain/self-play";
export { exactPairedSignTest, type SignTestVerdict } from "./domain/sign-test";
export * from "./domain/skill-rot";
export * from "./domain/socratic-trace-compiler";
export * from "./domain/workflow-crystallizer";
export type { CaptureInputs, MemoryCliPort, RepoIdentity } from "./ports";

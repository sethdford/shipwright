export { type ClassifyInput, type ClassifyResult, classifyAndDecide } from "./application/classify";
export * from "./application/exp-graph-cli";
export { runMemory } from "./application/memory";
export * from "./application/memory-lessons";
export type { MemoryRunOutcome } from "./application/memory-outcome";
export { memoryView } from "./application/memory-view";
export { type OptimizeIO, type OptimizeStore, runOptimize } from "./application/optimize";
export { type RetroIO, type RetroStore, runRetro } from "./application/retro";
export {
  type EarlierRetro,
  fileRetroCauses,
  MAX_FILED_PER_RUN,
  MAX_OPEN_RETRO,
  RETRO_LABELS,
  type RetroFilePorts,
} from "./application/retro-file";
export * from "./application/run-lessons";
export * from "./application/workflow-crystallizer-cli";
export * from "./domain/exp-graph";
export {
  classifyFailure,
  FAILURE_CLASSES,
  type FailureClass,
  type FailureEvidence,
  failureFingerprint,
} from "./domain/failure";
export { normalizeErrorLine } from "./domain/fingerprint";
export * from "./domain/last-attempt";
export * from "./domain/lesson-record";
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
export * from "./domain/run-lessons";
export * from "./domain/run-patterns";
export { type RetroCause, renderRetroIssue, retroIssueFacts } from "./domain/run-retro";
export * from "./domain/socratic-trace-compiler";
export * from "./domain/workflow-crystallizer";
export type { CaptureInputs, LessonFileCounts, MemoryCliPort, RepoIdentity } from "./ports";

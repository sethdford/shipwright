export { type ClassifyInput, type ClassifyResult, classifyAndDecide } from "./application/classify";
export { type MemoryRunOutcome, runMemory } from "./application/memory";
export {
  classifyFailure,
  FAILURE_CLASSES,
  type FailureClass,
  type FailureEvidence,
  failureFingerprint,
} from "./domain/failure";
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
  searchWeightedMemory,
  type WeightedMemoryHit,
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
  type Attempt,
  DEFAULT_RETRY_POLICY,
  decideRetry,
  parseAttempts,
  type RetryDecision,
  type RetryPolicy,
} from "./domain/retry";
export type { CaptureInputs, MemoryCliPort, RepoIdentity } from "./ports";

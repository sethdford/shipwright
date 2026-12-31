export { runCleanup } from "./application/cleanup";
export { type RunDatabase, runDb, type Spared } from "./application/db";
export { runDemo } from "./application/demo";
export { runDocs } from "./application/docs";
export { runDoctor } from "./application/doctor";
export {
  type HydrateOutcome,
  hydrate,
} from "./application/env-hydrate";
export { type InitOutcome, initEnvironment } from "./application/env-init";
export { ENV_AUTHOR_TOOLS } from "./application/env-prompts";
export { pruneCache } from "./application/env-prune";
export { computeKey, loadRecipe } from "./application/env-run";
export { type ServiceOutcome, servicesDown, servicesUp } from "./application/env-services";
export { type HygienePort, runHygiene } from "./application/hygiene";
export { runInit } from "./application/init";
export { ensureFacts, type FactPorts, factsInTree, knownFacts } from "./application/known-facts";
export { runPrep } from "./application/prep";
export { type ProveOutcome, proveRepo } from "./application/prove-repo";
export { runRelease } from "./application/release";
export { runSetup } from "./application/setup";
export { runUpgrade } from "./application/upgrade";
export type {
  CleanupArtifactsInfo,
  CleanupBranchesInfo,
  CleanupCheckpointsInfo,
  CleanupDirEntry,
  CleanupHeartbeatEntry,
  CleanupPort,
  CleanupWindow,
} from "./cleanup-ports";
export type { DoctorCmdResult, DoctorPort } from "./doctor-ports";
export { buildAgentCard } from "./domain/agent-card";
export {
  BOUNDED_CONTEXTS,
  isBoundedContext,
  listCapabilities,
  renderCapabilitiesMarkdown,
  renderCapabilitiesText,
  resolveDomainVerb,
  type SideEffectClass,
} from "./domain/capabilities";
export { filterOrphanedBranches } from "./domain/cleanup";
export * from "./domain/demo";
export {
  isReservedEnvName,
  RECIPE_PATH,
  relPathProblem,
  renderRecipe,
} from "./domain/env-recipe";
export {
  FACTS_PATH,
  factsNote,
  type Known,
  provenTest,
  type RepoFacts,
} from "./domain/repo-facts";
export type { DatabaseFacts, OpenWork } from "./domain/run-database";
export { type RepoFile, surveySources } from "./domain/source-survey";
export type {
  CacheEntry,
  EnvCache,
  EnvExecutor,
  EnvPorts,
  EnvSource,
  ExecOptions,
  FactStore,
  Scratch,
  TestKnowledge,
} from "./ports";

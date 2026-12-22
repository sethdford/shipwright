export { type PlatformIO, runChangelog } from "./application/changelog";
export { type CleanupIO, runCleanup } from "./application/cleanup";
export { runDb } from "./application/db";
export { type DemoIO, runDemo } from "./application/demo";
export { runDocs } from "./application/docs";
export { runDoctor } from "./application/doctor";
export {
  type HydrateOptions,
  type HydrateOutcome,
  type HydrateStatus,
  hydrate,
} from "./application/env-hydrate";
export { type InitOptions, type InitOutcome, initEnvironment } from "./application/env-init";
export { ENV_AUTHOR_TOOLS } from "./application/env-prompts";
export { type PrunePolicy, pickStale, pruneCache } from "./application/env-prune";
export { computeKey, type LoadedRecipe, loadRecipe } from "./application/env-run";
export { type ServiceOutcome, servicesDown, servicesUp } from "./application/env-services";
export { hello } from "./application/hello";
export { type HygieneIO, type HygienePort, runHygiene } from "./application/hygiene";
export { runInit } from "./application/init";
export { type PrepIO, runPrep } from "./application/prep";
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
export type { DoctorCmdResult, DoctorIO, DoctorPort } from "./doctor-ports";
export { type A2AAgentCard, type A2ASkill, buildAgentCard } from "./domain/agent-card";
export {
  BOUNDED_CONTEXTS,
  type BoundedContext,
  CAPABILITY_CATALOG,
  type CapabilityEntry,
  type CapabilityFilter,
  isBoundedContext,
  listCapabilities,
  renderCapabilitiesText,
  resolveDomainVerb,
  type SideEffectClass,
} from "./domain/capabilities";
export { filterOrphanedBranches } from "./domain/cleanup";
export * from "./domain/demo";
export {
  type AutoSection,
  extractAutoSections,
  renderFeatureFlagsTable,
  renderScriptsTable,
  renderTestSuitesTable,
  replaceAutoSection,
} from "./domain/docs-sync";
export { detectRecipe } from "./domain/env-detect";
export { isCacheKey } from "./domain/env-key";
export {
  type EnvRecipe,
  isReservedEnvName,
  parseRecipe,
  RECIPE_PATH,
  relPathProblem,
  renderRecipe,
} from "./domain/env-recipe";
export {
  buildHygieneReport,
  buildPlatformHygieneReport,
  countHardcodedFallbacks,
  type HygieneFindings,
  inspect,
  renderHygieneHelp,
} from "./domain/hygiene";
export {
  bumpVersion,
  compareVersions,
  formatVersion,
  getCommitType,
  type ParsedCommit,
  parseGitLog,
  parseVersion,
  recommendBump,
  renderChangelogMarkdown,
  type SemVer,
} from "./domain/release-semver";
export { type RepoFile, type SourceSurvey, surveySources } from "./domain/source-survey";
export type {
  CacheEntry,
  EnvCache,
  EnvExecutor,
  EnvPorts,
  EnvSource,
  ExecOptions,
  RecipeOrigin,
  Scratch,
} from "./ports";

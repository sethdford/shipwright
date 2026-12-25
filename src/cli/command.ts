import type {
  AgentWorktreePort,
  ContextEnginePort,
  DeliveryPorts,
  LoopPorts,
  PipelinePlacePort,
  PipelinePorts,
  StewardPorts,
  TrustPort,
  TwinRuntimePort,
} from "../contexts/delivery";
import type { RepoDocs } from "../contexts/governance";
import type {
  A2AClientPort,
  ChecksPort,
  CiWorkflowPort,
  ConnectPort,
  GithubAppPort,
  PrLifecyclePort,
} from "../contexts/integrations";
import type {
  CostStore,
  LineChannel,
  RepoModelPorts,
  RoutingPorts,
} from "../contexts/intelligence";
import type {
  MemoryCliPort,
  OptimizeStore,
  RetroStore,
  SelfPlayEvaluator,
} from "../contexts/learning";
import type { LedgerPorts, LedgerScope, ObservabilityPorts } from "../contexts/observability";
import type {
  DaemonPorts,
  FixPort,
  FleetPort,
  RemotePort,
  SafetyPorts,
  SupervisorPort,
} from "../contexts/orchestration";
import type { AcceptancePorts, DecomposePort, SplitPort, TriagePort } from "../contexts/planning";
import type { CleanupPort, DoctorPort, EnvPorts, HygienePort } from "../contexts/platform";
import type {
  ArchitecturePort,
  BenchFactory,
  BrowserHttpProbePort,
  DiffVerifyPort,
  EvidencePort,
  FuzzPort,
  MutationPort,
  OversightPort,
  ProofPorts,
  QualityPorts,
  RedteamPort,
  RegressionPort,
  ReviewRerunPort,
  TestgenPort,
  VerifierPorts,
} from "../contexts/quality";
import type { ReaperPort } from "../contexts/teams";
import type { Durability } from "../shared/kernel/durability";
import type { FileReader, WorkspaceStore } from "../shared/kernel/ports";

export interface CliIO {
  out(text: string): void;
  err(text: string): void;
}

export interface CommandContext {
  readonly io: CliIO;
  readonly version: string;
  /** The process environment (read in main.ts; commands never touch process.env). */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Adapters for the safety commands, built on first call (commands that need none never call it). */
  readonly safety: () => SafetyPorts;
  /** File reads for commands; built by main.ts from the adapter (commands never touch node:fs). */
  readonly files: () => FileReader;
  /** Read-only delivery data for the scorecard, built on first call. */
  readonly quality: () => QualityPorts;
  /** Git, GitHub reads, the stored model and the critic agent for `verify`, built on first call. */
  readonly verifier: () => VerifierPorts;
  /** Governance documents and lessons from git (ADR-0010), built by main.ts. */
  readonly repoDocs: () => RepoDocs;
  /** Agents, worktrees and the test runner for the build tournament, built on first call. */
  readonly delivery: () => DeliveryPorts;
  /** Acceptance-test ports for a repository root (default: the working directory), built by main.ts. */
  readonly acceptance: (root?: string) => AcceptancePorts;
  /** The repository world model's adapters (ADR-0016), built by main.ts. */
  readonly repoModel: () => RepoModelPorts;
  /** This process's stdin and stdout as lines, for a stdio server (the MCP transport). */
  readonly stdio: () => LineChannel;
  /** The routing log and clock for `shipwright route` (ADR-0014), built by main.ts. */
  readonly routing: () => RoutingPorts;
  /** Durable token cost, daily budget, and pricing store for `shipwright cost`. */
  readonly cost: () => CostStore;
  /** Benchmark adapters (workspaces, agents, grader, results store), built on first call. */
  readonly bench: () => BenchFactory;
  /** GitHub reads and writes and the local diff for the PR steward (ADR-0017), built on first call. */
  readonly steward: () => StewardPorts;
  /** Recipe, cache, executor and agent for `shipwright env` (ADR-0020), built on first call. */
  readonly environments: () => EnvPorts;
  /** Run-the-app proof adapters for the working directory (ADR-0019); null outDir = state dir. */
  readonly proof: (outDir: string | null) => ProofPorts;
  /** Git worktree operations for `shipwright worktree`, built on first call. */
  readonly worktree: () => AgentWorktreePort;
  /** Read-only observability adapters for `logs`, `status`, and `vitals`, built on first call. */
  readonly observability: () => ObservabilityPorts;
  /** Durable worker loop, GitHub, and runtime adapters for `daemon`, built on first call. */
  readonly daemon: (repo?: string) => DaemonPorts;
  /** OS service supervision adapters for `shipwright launchd` (macOS launchd / Linux systemd). */
  readonly supervisor: () => SupervisorPort;
  /** Remote machine registry and SSH deploy ports for `shipwright remote`. */
  readonly remote: () => RemotePort;
  /** Multi-repo bulk fix runner ports for `shipwright fix`. */
  readonly fix: () => FixPort;
  /** Multi-repo fleet daemon orchestration ports for `shipwright fleet`. */
  readonly fleet: () => FleetPort;
  /** Durable loop ports for `shipwright loop`, built on first call. */
  readonly loop: () => LoopPorts;
  /** Durable pipeline ports for `shipwright pipeline`, built on first call. */
  readonly pipeline: () => PipelinePorts;
  /** The folder and the background process of a pipeline run, built on first call. */
  readonly pipelinePlace: () => PipelinePlacePort;
  /** Issue complexity and DAG scheduling ports for `shipwright decompose`, built on first call. */
  readonly decompose: () => DecomposePort;
  /** GitHub as `shipwright decompose split` uses it (ADR-0064), built on first call. */
  readonly split: () => SplitPort;
  /** Persistent repo/global learning store for `shipwright memory`, built on first call. */
  readonly memory: () => MemoryCliPort;
  /** Issue triage and team recommendation ports for `shipwright triage`, built on first call. */
  readonly triage: () => TriagePort;
  /** GitHub Actions CI workflow authoring and analysis port for `shipwright ci`, built on first call. */
  readonly ci: () => CiWorkflowPort;
  /** GitHub Checks API ports for `shipwright checks`, built on first call. */
  readonly checks: () => ChecksPort;
  /** Autonomous PR lifecycle management ports for `shipwright pr`, built on first call. */
  readonly pr: () => PrLifecyclePort;
  /** Context gathering engine ports for `shipwright context`, built on first call. */
  readonly contextEngine: () => ContextEnginePort;
  /** Machine-verifiable proof ports for `shipwright evidence`, built on first call. */
  readonly evidence: () => EvidencePort;
  /** Automatic tmux pane and team directory cleanup ports for `shipwright reaper`, built on first call. */
  readonly reaper: () => ReaperPort;
  /** Dashboard sync and team join ports for `shipwright connect`, built on first call. */
  readonly connect: () => ConnectPort;
  /** Environment and installation diagnostics ports for `shipwright doctor`, built on first call. */
  readonly doctor: () => DoctorPort;
  /** Diff-scoped mutation testing ports for `shipwright mutate`, built on first call. */
  readonly mutation: () => MutationPort;
  /** Differential behavior prover ports for `shipwright diff-verify`, built on first call. */
  readonly diffVerify: () => DiffVerifyPort;
  /** Orphaned session, artifact, and branch cleanup ports for `shipwright cleanup`. */
  readonly cleanup: () => CleanupPort;
  /** Canonical SHA-deduped PR review rerun ports for `shipwright review-rerun`. */
  readonly reviewRerun: () => ReviewRerunPort;
  /** Baseline and regression detection ports for `shipwright regression`. */
  readonly regression: () => RegressionPort;
  /** Architecture model build, validate, and evolve ports for `shipwright architecture`. */
  readonly architecture: () => ArchitecturePort;
  /** Signed ProofReceipt attestation and 3-tier trust policy ports for `shipwright trust`. */
  readonly trust: () => TrustPort;
  /** GitHub App sign-in and webhook signatures for `shipwright github-app`. */
  readonly githubApp: () => GithubAppPort;
  /** Exploit-gated security verification and MCP/skill pinning ports for `shipwright redteam`. */
  readonly fuzz: () => FuzzPort;
  readonly redteam: () => RedteamPort;
  /** Sprint retrospective engine store for `shipwright retro`. */
  readonly retro: () => RetroStore;
  /** Self-tuning optimization loop store for `shipwright optimize`. */
  readonly optimize: () => OptimizeStore;
  /** Repository hygiene and audit ports for `shipwright hygiene`. */
  readonly hygiene: () => HygienePort;
  /** Test coverage, gap detection, and quality scoring ports for `shipwright testgen`. */
  readonly testgen: () => TestgenPort;
  /** Quality oversight board ports for `shipwright oversight`. */
  readonly oversight: () => OversightPort;
  /** Shared durable SQLite/Postgres WorkQueue, RunJournal, Signals & SideEffects port. */
  readonly durability: () => Durability;
  /** F5-compliant workspace file and argv process store for CLI use cases. */
  readonly workspace: () => WorkspaceStore;
  /** Outbound Linux Foundation A2A v1.0 HTTP/SSE client port. */
  readonly a2a: () => A2AClientPort;
  /** Ephemeral production-twin sandbox & chaos replay runtime for `shipwright twin`. */
  readonly twin: () => TwinRuntimePort;
  /** Live behavioral/DOM HTTP probe with SHA-256 evidence digest for `shipwright proof browser`. */
  readonly browserProbe: () => BrowserHttpProbePort;
  /** Grounded cross-context SAGE self-play evaluator for `shipwright self-play`. */
  readonly selfPlayEvaluator: () => SelfPlayEvaluator;
  /** Fenced Run Ledger and read-only RunIndex ports for `shipwright ledger` (W2-08 / W2-09). */
  readonly ledger: (opts?: {
    readonly dir?: string;
    readonly scope?: LedgerScope;
    readonly requireSentinel?: boolean;
  }) => LedgerPorts;
}

/** Metadata is the single source for help text and docs/reference/cli.md. */
export interface Command {
  readonly name: string;
  readonly aliases: readonly string[];
  readonly summary: string;
  readonly usage: string;
  /** Accepted flags that neither `usage` nor `--help` shows, e.g. `--alpha <n>`. */
  readonly moreFlags?: readonly string[];
  /** The only words accepted as the first argument, for a command that cannot refuse others itself. */
  readonly subcommands?: readonly string[];
  /**
   * What each subcommand cannot answer without: `"--files"`, either of `"--input|--demo"` or `"<text>|--issue"`, or a
   * positional `"<task>"`. Without it the command would report on numbers that nobody gave it.
   */
  readonly needs?: Readonly<Record<string, readonly string[]>>;
  /** Subcommands that people may still type but that do nothing yet, and what to use instead. */
  readonly notBuilt?: Readonly<Record<string, string>>;
  /** The command refuses bad arguments itself, with an exit code that carries a meaning (`paused`). */
  readonly refusesOwnArgs?: boolean;
  run(args: readonly string[], ctx: CommandContext): Promise<number>;
}

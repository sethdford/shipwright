import type {
  AgentWorktreePort,
  DeliveryPorts,
  LoopPorts,
  PipelinePlacePort,
  PipelinePorts,
  TrustPort,
} from "../contexts/delivery";
import type { RepoDocs, RepoHistory, ReviewCorrections } from "../contexts/governance";
import type {
  A2AClientPort,
  ConnectPort,
  GithubAppPort,
  PrLifecyclePort,
} from "../contexts/integrations";
import type { CostStore, LineChannel, RoutingPorts } from "../contexts/intelligence";
import type { MemoryCliPort, RetroStore } from "../contexts/learning";
import type { LedgerPorts, LedgerScope, ObservabilityPorts } from "../contexts/observability";
import type {
  DaemonPorts,
  FixPort,
  FleetPort,
  RemotePort,
  SafetyPorts,
  SupervisorPort,
} from "../contexts/orchestration";
import type { AcceptancePorts, BacklogPort, DecomposePort, SplitPort } from "../contexts/planning";
import type {
  CleanupPort,
  DoctorPort,
  EnvPorts,
  FactPorts,
  HygienePort,
  RunDatabase,
} from "../contexts/platform";
import type {
  BenchFactory,
  BrowserHttpProbePort,
  MutationPort,
  ProofPorts,
  QualityPorts,
  RedteamPort,
  RegressionPort,
  ReviewRerunPort,
  VerifierPorts,
} from "../contexts/quality";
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
  readonly repoHistory: () => RepoHistory;
  /** What people corrected in reviews on GitHub, for `governance rules --from-reviews` (ADR-0107). */
  readonly reviewCorrections: () => ReviewCorrections;
  /** Agents, worktrees and the test runner for the build tournament, built on first call. */
  readonly delivery: () => DeliveryPorts;
  /** Acceptance-test ports for a repository root (default: the working directory), built by main.ts. */
  readonly acceptance: (root?: string) => AcceptancePorts;
  /** This process's stdin and stdout as lines, for a stdio server (the MCP transport). */
  readonly stdio: () => LineChannel;
  /** The routing log and clock for `shipwright route` (ADR-0014), built by main.ts. */
  readonly routing: () => RoutingPorts;
  /** Durable token cost, daily budget, and pricing store for `shipwright cost`. */
  readonly cost: () => CostStore;
  /** Benchmark adapters (workspaces, agents, grader, results store), built on first call. */
  readonly bench: () => BenchFactory;
  /** Recipe, cache, executor and agent for `shipwright env` (ADR-0020), built on first call. */
  readonly environments: () => EnvPorts;
  /** Proves what works in a repository (ADR-0100). */
  readonly facts: () => FactPorts;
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
  /** The open issues that `shipwright strategic` reads, built on first call. */
  readonly backlog: () => BacklogPort;
  /** Autonomous PR lifecycle management ports for `shipwright pr`, built on first call. */
  readonly pr: () => PrLifecyclePort;
  /** Dashboard sync and team join ports for `shipwright connect`, built on first call. */
  readonly connect: () => ConnectPort;
  /** Environment and installation diagnostics ports for `shipwright doctor`, built on first call. */
  readonly doctor: () => DoctorPort;
  /** Diff-scoped mutation testing ports for `shipwright mutate`, built on first call. */
  readonly mutation: () => MutationPort;
  /** Orphaned session, artifact, and branch cleanup ports for `shipwright cleanup`. */
  readonly cleanup: () => CleanupPort;
  /** Canonical SHA-deduped PR review rerun ports for `shipwright review-rerun`. */
  readonly reviewRerun: () => ReviewRerunPort;
  /** Baseline and regression detection ports for `shipwright regression`. */
  readonly regression: () => RegressionPort;
  /** Signed ProofReceipt attestation and 3-tier trust policy ports for `shipwright trust`. */
  readonly trust: () => TrustPort;
  /** GitHub App sign-in and webhook signatures for `shipwright github-app`. */
  readonly githubApp: () => GithubAppPort;
  readonly redteam: () => RedteamPort;
  /** Sprint retrospective engine store for `shipwright retro`. */
  readonly retro: () => RetroStore;
  /** Repository hygiene and audit ports for `shipwright hygiene`. */
  readonly hygiene: () => HygienePort;
  /** The database that runs write to, for `shipwright db` and `shipwright doctor`. */
  readonly runDatabase: () => RunDatabase;
  /** F5-compliant workspace file and argv process store for CLI use cases. */
  readonly workspace: () => WorkspaceStore;
  /** Outbound Linux Foundation A2A v1.0 HTTP/SSE client port. */
  readonly a2a: () => A2AClientPort;
  /** Live behavioral/DOM HTTP probe with SHA-256 evidence digest for `shipwright proof browser`. */
  readonly browserProbe: () => BrowserHttpProbePort;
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

import type { CliIO, CommandContext } from "../cli/command";
import type {
  AgentWorktreePort,
  ContextEnginePort,
  DeliveryPorts,
  LoopPorts,
  PipelinePlacePort,
  PipelinePorts,
  StewardPorts,
  TrustPort,
} from "../contexts/delivery";
import type { RepoDocs } from "../contexts/governance";
import type {
  ChecksPort,
  CiWorkflowPort,
  ConnectPort,
  PrLifecyclePort,
} from "../contexts/integrations";
import type { LineChannel, RepoModelPorts, RoutingPorts } from "../contexts/intelligence";
import type { MemoryCliPort } from "../contexts/learning";
import type { ObservabilityPorts } from "../contexts/observability";
import type {
  DaemonPorts,
  FixPort,
  FleetPort,
  RemotePort,
  SafetyPorts,
  SupervisorPort,
} from "../contexts/orchestration";
import type { AcceptancePorts, DecomposePort, SplitPort, TriagePort } from "../contexts/planning";
import type { CleanupPort, DoctorPort, EnvPorts } from "../contexts/platform";
import type {
  ArchitecturePort,
  BenchFactory,
  DiffVerifyPort,
  EvidencePort,
  FuzzPort,
  MutationPort,
  ProofPorts,
  QualityPorts,
  RedteamPort,
  RegressionPort,
  ReviewRerunPort,
  VerifierPorts,
} from "../contexts/quality";
import type { ReaperPort } from "../contexts/teams";
import type { FileReader, WorkspaceStore } from "../shared/kernel/ports";

export interface CapturedIO extends CliIO {
  readonly outLines: string[];
  readonly errLines: string[];
}

export function captureIO(): CapturedIO {
  const outLines: string[] = [];
  const errLines: string[] = [];
  return {
    outLines,
    errLines,
    out: (t) => outLines.push(t),
    err: (t) => errLines.push(t),
  };
}

/** A getter that throws unless the test supplied the dependency. */
function given<T>(value: T | undefined, what: string): () => T {
  return () => {
    if (value === undefined) throw new Error(`this command was not given ${what}`);
    return value;
  };
}

export interface HarnessPorts {
  readonly repoDocs?: RepoDocs;
  readonly quality?: QualityPorts;
  readonly routing?: RoutingPorts;
  readonly cost?: import("../contexts/intelligence").CostStore;
  readonly bench?: BenchFactory;
  readonly verifier?: VerifierPorts;
  readonly delivery?: DeliveryPorts;
  readonly steward?: StewardPorts;
  readonly repoModel?: RepoModelPorts;
  readonly stdio?: LineChannel;
  readonly acceptance?: (root?: string) => AcceptancePorts;
  readonly environments?: EnvPorts;
  readonly proof?: (outDir: string | null) => ProofPorts;
  readonly worktree?: AgentWorktreePort;
  readonly observability?: ObservabilityPorts;
  readonly daemon?: DaemonPorts;
  readonly supervisor?: SupervisorPort;
  readonly remote?: RemotePort;
  readonly fix?: FixPort;
  readonly fleet?: FleetPort;
  readonly loop?: LoopPorts;
  readonly pipeline?: PipelinePorts;
  readonly pipelinePlace?: PipelinePlacePort;
  readonly decompose?: DecomposePort;
  readonly split?: SplitPort;
  readonly memory?: MemoryCliPort;
  readonly triage?: TriagePort;
  readonly ci?: CiWorkflowPort;
  readonly checks?: ChecksPort;
  readonly pr?: PrLifecyclePort;
  readonly contextEngine?: ContextEnginePort;
  readonly evidence?: EvidencePort;
  readonly reaper?: ReaperPort;
  readonly connect?: ConnectPort;
  readonly doctor?: DoctorPort;
  readonly mutation?: MutationPort;
  readonly diffVerify?: DiffVerifyPort;
  readonly cleanup?: CleanupPort;
  readonly reviewRerun?: ReviewRerunPort;
  readonly regression?: RegressionPort;
  readonly architecture?: ArchitecturePort;
  readonly trust?: TrustPort;
  readonly githubApp?: import("../contexts/integrations").GithubAppPort;
  readonly fuzz?: FuzzPort;
  readonly redteam?: RedteamPort;
  readonly retro?: import("../contexts/learning").RetroStore;
  readonly optimize?: import("../contexts/learning").OptimizeStore;
  readonly hygiene?: import("../contexts/platform").HygienePort;
  readonly testgen?: import("../contexts/quality").TestgenPort;
  readonly oversight?: import("../contexts/quality").OversightPort;
  readonly workspace?: WorkspaceStore;
  readonly a2a?: import("../contexts/integrations").A2AClientPort;
  readonly twin?: import("../contexts/delivery").TwinRuntimePort;
  readonly browserProbe?: import("../contexts/quality").BrowserHttpProbePort;
  readonly selfPlayEvaluator?: import("../contexts/learning").SelfPlayEvaluator;
  readonly durability?: import("../shared/kernel/durability").Durability;
  readonly ledger?: (opts?: {
    readonly dir?: string;
    readonly scope?: import("../contexts/observability").LedgerScope;
    readonly requireSentinel?: boolean;
  }) => import("../contexts/observability").LedgerPorts;
}

function frontierPorts(ports: HarnessPorts) {
  return {
    trust: given(ports.trust, "trust ports"),
    githubApp: given(ports.githubApp, "GitHub App port"),
    fuzz: given(ports.fuzz, "a fuzz port"),
    redteam: given(ports.redteam, "redteam ports"),
    retro: given(ports.retro, "retro ports"),
    optimize: given(ports.optimize, "optimize ports"),
    hygiene: given(ports.hygiene, "hygiene ports"),
    testgen: given(ports.testgen, "testgen ports"),
    oversight: given(ports.oversight, "oversight ports"),
    durability: given(ports.durability, "durability ports"),
    workspace: given(ports.workspace, "workspace store"),
    a2a: given(ports.a2a, "a2a ports"),
    twin: given(ports.twin, "twin runtime"),
    browserProbe: given(ports.browserProbe, "browser HTTP probe"),
    selfPlayEvaluator: given(ports.selfPlayEvaluator, "self-play evaluator"),
    ledger: (opts?: {
      readonly dir?: string;
      readonly scope?: import("../contexts/observability").LedgerScope;
      readonly requireSentinel?: boolean;
    }) => given(ports.ledger, "ledger ports")()(opts),
  };
}

function extraPorts(ports: HarnessPorts) {
  return {
    worktree: given(ports.worktree, "worktree ports"),
    observability: given(ports.observability, "observability ports"),
    daemon: given(ports.daemon, "daemon ports"),
    supervisor: given(ports.supervisor, "supervisor ports"),
    remote: given(ports.remote, "remote ports"),
    fix: given(ports.fix, "fix ports"),
    fleet: given(ports.fleet, "fleet ports"),
    loop: given(ports.loop, "loop ports"),
    pipeline: given(ports.pipeline, "pipeline ports"),
    pipelinePlace: given(ports.pipelinePlace, "pipeline place"),
    decompose: given(ports.decompose, "decompose ports"),
    split: given(ports.split, "split ports"),
    memory: given(ports.memory, "memory ports"),
    triage: given(ports.triage, "triage ports"),
    ci: given(ports.ci, "ci ports"),
    checks: given(ports.checks, "checks ports"),
    pr: given(ports.pr, "pr ports"),
    contextEngine: given(ports.contextEngine, "context engine ports"),
    evidence: given(ports.evidence, "evidence ports"),
    reaper: given(ports.reaper, "reaper ports"),
    connect: given(ports.connect, "connect ports"),
    doctor: given(ports.doctor, "doctor ports"),
    mutation: given(ports.mutation, "mutation ports"),
    diffVerify: given(ports.diffVerify, "diff-verify ports"),
    cleanup: given(ports.cleanup, "cleanup ports"),
    reviewRerun: given(ports.reviewRerun, "review-rerun ports"),
    regression: given(ports.regression, "regression ports"),
    architecture: given(ports.architecture, "architecture ports"),
    ...frontierPorts(ports),
  };
}

/** A command context. Each port getter throws unless the test gave it (commands that use none need none). */
export function commandContext(
  io: CliIO,
  safety?: SafetyPorts,
  env: Readonly<Record<string, string | undefined>> = {},
  files?: FileReader,
  ports: HarnessPorts = {},
): CommandContext {
  return {
    io,
    version: "5.0.0",
    env,
    safety: given(safety, "safety ports"),
    files: given(files, "a file reader"),
    repoDocs: given(ports.repoDocs, "repository documents"),
    quality: given(ports.quality, "quality ports"),
    delivery: given(ports.delivery, "delivery ports"),
    steward: given(ports.steward, "steward ports"),
    bench: given(ports.bench, "bench ports"),
    verifier: given(ports.verifier, "verifier ports"),
    routing: given(ports.routing, "routing ports"),
    cost: given(ports.cost, "cost store"),
    repoModel: given(ports.repoModel, "repository model ports"),
    stdio: given(ports.stdio, "a stdio channel"),
    environments: given(ports.environments, "environment ports"),
    acceptance: (root) => given(ports.acceptance, "acceptance ports")()(root),
    proof: (outDir) => given(ports.proof, "proof ports")()(outDir),
    ...extraPorts(ports),
  };
}

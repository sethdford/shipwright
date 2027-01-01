import type { CliIO, CommandContext } from "../cli/command";
import type {
  AgentWorktreePort,
  DeliveryPorts,
  LoopPorts,
  PipelinePlacePort,
  PipelinePorts,
  TrustPort,
} from "../contexts/delivery";
import type { RepoDocs, RepoHistory, ReviewCorrections } from "../contexts/governance";
import type { ConnectPort, PrLifecyclePort } from "../contexts/integrations";
import type { LineChannel, RoutingPorts } from "../contexts/intelligence";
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
import type { AcceptancePorts, BacklogPort, DecomposePort, SplitPort } from "../contexts/planning";
import type { CleanupPort, DoctorPort, EnvPorts, FactPorts } from "../contexts/platform";
import type {
  BenchFactory,
  MutationPort,
  ProofPorts,
  QualityPorts,
  RedteamPort,
  RegressionPort,
  ReviewRerunPort,
  VerifierPorts,
} from "../contexts/quality";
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
  readonly repoHistory?: RepoHistory;
  readonly reviewCorrections?: ReviewCorrections;
  readonly quality?: QualityPorts;
  readonly routing?: RoutingPorts;
  readonly cost?: import("../contexts/intelligence").CostStore;
  readonly bench?: BenchFactory;
  readonly verifier?: VerifierPorts;
  readonly delivery?: DeliveryPorts;
  readonly stdio?: LineChannel;
  readonly acceptance?: (root?: string) => AcceptancePorts;
  readonly environments?: EnvPorts;
  readonly facts?: FactPorts;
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
  readonly backlog?: BacklogPort;
  readonly pr?: PrLifecyclePort;
  readonly connect?: ConnectPort;
  readonly doctor?: DoctorPort;
  readonly mutation?: MutationPort;
  readonly cleanup?: CleanupPort;
  readonly reviewRerun?: ReviewRerunPort;
  readonly regression?: RegressionPort;
  readonly trust?: TrustPort;
  readonly githubApp?: import("../contexts/integrations").GithubAppPort;
  readonly redteam?: RedteamPort;
  readonly retro?: import("../contexts/learning").RetroStore;
  readonly hygiene?: import("../contexts/platform").HygienePort;
  readonly runDatabase?: import("../contexts/platform").RunDatabase;
  readonly workspace?: WorkspaceStore;
  readonly a2a?: import("../contexts/integrations").A2AClientPort;
  readonly browserProbe?: import("../contexts/quality").BrowserHttpProbePort;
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
    redteam: given(ports.redteam, "redteam ports"),
    retro: given(ports.retro, "retro ports"),
    hygiene: given(ports.hygiene, "hygiene ports"),
    runDatabase: given(ports.runDatabase, "run database"),
    workspace: given(ports.workspace, "workspace store"),
    a2a: given(ports.a2a, "a2a ports"),
    browserProbe: given(ports.browserProbe, "browser HTTP probe"),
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
    backlog: given(ports.backlog, "backlog ports"),
    pr: given(ports.pr, "pr ports"),
    connect: given(ports.connect, "connect ports"),
    doctor: given(ports.doctor, "doctor ports"),
    mutation: given(ports.mutation, "mutation ports"),
    cleanup: given(ports.cleanup, "cleanup ports"),
    reviewRerun: given(ports.reviewRerun, "review-rerun ports"),
    regression: given(ports.regression, "regression ports"),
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
    repoHistory: given(ports.repoHistory, "repository history"),
    reviewCorrections: given(ports.reviewCorrections, "review corrections"),
    quality: given(ports.quality, "quality ports"),
    delivery: given(ports.delivery, "delivery ports"),
    bench: given(ports.bench, "bench ports"),
    verifier: given(ports.verifier, "verifier ports"),
    routing: given(ports.routing, "routing ports"),
    cost: given(ports.cost, "cost store"),
    stdio: given(ports.stdio, "a stdio channel"),
    environments: given(ports.environments, "environment ports"),
    facts: given(ports.facts, "fact ports"),
    acceptance: (root) => given(ports.acceptance, "acceptance ports")()(root),
    proof: (outDir) => given(ports.proof, "proof ports")()(outDir),
    ...extraPorts(ports),
  };
}

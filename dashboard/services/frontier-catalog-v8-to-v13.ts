/** What versions v8 to v13 ship: one card on the dashboard for each. Data only. */
import type { FrontierVersion } from "./frontier-catalog.js";

export const EARLY_VERSIONS: readonly FrontierVersion[] = [
{
  "version": "v8",
  "facts": {
    "adr": "ADR-0033",
    "generation": "beyond-late-2026-frontier",
    "pqSignatureScheme": "Ed25519 + ML-DSA-65 seal (ADR-0044)"
  },
  "engines": [
    {
      "id": "V8_1_SPEC_FAITHFULNESS",
      "name": "4-Bucket Executable Spec Faithfulness Gate",
      "paperRef": "Verus-SpecGym (arXiv:2605.26457)",
      "command": "shipwright spec faithfulness --file <spec.md> --json",
      "detail": "Auto-synthesizes sound/unsound/complete/incomplete probes proving spec semantics match intent"
    },
    {
      "id": "V8_2_PASAC_BOUNDARY",
      "name": "5-Layer Proactive Boundary Assurance Stack (PASAC / BAS)",
      "paperRef": "Agent Security Incidents 2026 (arXiv:2610.12463)",
      "command": "shipwright boundary verify --egress-blocked true --zero-progress 0 --probes 0 --target <path> --json",
      "detail": "Measured containment, signed scope contracts, mandatory safe-exit abstention & covert-channel detection"
    },
    {
      "id": "V8_3_SELECTIVE_VERIFIER",
      "name": "Selective Step-Level Action Verification (<5% High-Leverage)",
      "paperRef": "SWE-Verifier (arXiv:2610.30284)",
      "command": "delivery/domain/selective-verifier (two-stage rubric)",
      "detail": "Micro-branches only consequential steps (~1.08x vs 4.19x Best-of-N) with safety/test vetoes"
    },
    {
      "id": "V8_4_SGVR_CLARITY",
      "name": "SGVR Sub-Goal Milestones & Active Ambiguity Entropy Gate",
      "paperRef": "SGVR & Active Clarification (arXiv:2612.26814)",
      "command": "shipwright spec clarity|milestones --file <doc.md> --json",
      "detail": "Halts ambiguous issues with 1-3 high-info-gain questions & binds plan.md to drift-catching checks"
    },
    {
      "id": "V8_5_RELEASE_CAMPAIGN",
      "name": "Third-Generation Multi-PR Release Evolution Campaign Engine",
      "paperRef": "SWE-EVO (arXiv:2512.18470) / SWE Refactor Bench (arXiv:2608.23564)",
      "command": "shipwright campaign <plan|verify|rollback> --file <campaign.json>",
      "detail": "Disjoint-path topological waves, inter-PR ABI contract verification & stacked rollback/rebase planner"
    },
    {
      "id": "V8_6_SOCRATIC_PQ",
      "name": "Socratic Trace Rule Compiler + Sealed Receipts",
      "paperRef": "Socratic-SWE (arXiv:2606.07412) + Dec 2026 Joint PQC Roadmap",
      "command": "learning/socratic-trace-compiler + delivery/receipt-keyring",
      "detail": "Mines CEGAR/PCC/review traces into micro-regressions & seals the proof receipt with this machine's key"
    }
  ]
},
{
  "version": "v9",
  "facts": {
    "adr": "ADR-0034",
    "generation": "post-late-2026-frontier"
  },
  "counters": [
    "fuzzRuns",
    "crashesMinimized",
    "harnessAudits",
    "expGraphNodes",
    "guardsProvedZ3",
    "counterfactualReports"
  ],
  "engines": [
    {
      "id": "V9_1_SWE_FUZZ",
      "name": "SWE-Fuzz: inputs that crash a function or change its answers",
      "paperRef": "SWE-Fuzz (arXiv:2612.11350)",
      "command": "shipwright fuzz run <file> <function> --json",
      "detail": "Deterministic PRNG boundary mutator, branch-coverage tracking & delta-minimized crash reproducers"
    },
    {
      "id": "V9_2_HARNESS_TAX",
      "name": "HarnessTax Overhead Profiler & Auto-Pruner",
      "paperRef": "UC Berkeley Harness Tax (Dec 2026)",
      "command": "shipwright harness audit|prune --file <trace.json> --json",
      "detail": "Measures per-gate token/latency overhead vs marginal defects caught and prunes negative-ROI bloat"
    },
    {
      "id": "V9_3_EXP_GRAPH",
      "name": "Anti-Inflation Code-Invalidated Portable Experience Graph",
      "paperRef": "ExpGraph (arXiv:2608.00017 / arXiv:2611.03219)",
      "command": "learning/domain/exp-graph (SHA-256 invalidation + decay)",
      "detail": "Pins learned lessons to file SHA-256 hashes, auto-invalidates on code drift & bounds memory inflation"
    },
    {
      "id": "V9_4_VERIFIED_GUARDS",
      "name": "Machine-Checked Synthesized Runtime Guards (Z3 QF_LIA)",
      "paperRef": "Vero / Verified Runtime Guards (arXiv:2612.19882 / arXiv:2608.13522v2)",
      "command": "shipwright guard synthesize --demo|--contract <policy.json> --json",
      "detail": "Compiles locked contracts into standalone TypeScript guards with live Z3 PROVED_BYPASS_FREE certificates"
    },
    {
      "id": "V9_5_COUNTERFACTUAL_TOM",
      "name": "Counterfactual Multi-Agent Credit Assignment & ToM-SWE",
      "paperRef": "Counterfactual Credit (arXiv:2612.22657) + SWE-Journey / ToM-SWE",
      "command": "observability/domain/counterfactual-blame",
      "detail": "Normalized causal root-cause attribution across agent spans + silent maintainer taste alignment scoring"
    },
    {
      "id": "V9_6_ALPHAEVOLVE_EQ",
      "name": "Equivalence-Proved Algorithmic Evolution",
      "paperRef": "AlphaEvolve / FrontierOR (arXiv:2611.26171)",
      "command": "intelligence/domain/algo-evolve",
      "detail": "Hard-vetoes non-equivalent candidates (value + error parity) & promotes Pareto-optimal speedups"
    }
  ]
},
{
  "version": "v12",
  "facts": {
    "adr": "ADR-0037",
    "generation": "proof-carrying-causal-singularity"
  },
  "counters": [
    "virDocumentsCompiled",
    "satisficingBlocked",
    "ifcFlowsDenied",
    "envelopesComputed",
    "causalDiagnoses",
    "crdtConflictsCaught",
    "offlineReplaysDeterministic",
    "topologiesSelected",
    "homogenizationReseeds",
    "ouroborosCycles",
    "ouroborosPromoted",
    "ouroborosKernelBlocks"
  ],
  "engines": [
    {
      "id": "V12_1_VERIFICATION_IR",
      "name": "Unified Verification IR (VIR-1) & Contrapuntal Spec Validation",
      "domain": "PL/Formal",
      "paperRef": "arXiv:2611.02285 · arXiv:2608.07625 · arXiv:2610.30059",
      "command": "shipwright spec vir --demo",
      "detail": "Compiles specs once to VIR-1 and lowers simultaneously to Z3 SMT-LIB2, Lean 4, TS guards, and Contrapuntal tables."
    },
    {
      "id": "V12_2_SPEC_SATISFICING",
      "name": "Specification Satisficing Detector & Counterfactual Challenger",
      "domain": "PL/Formal",
      "paperRef": "arXiv:2611.16289",
      "command": "shipwright spec challenge --demo",
      "detail": "Blocks overfitted patches missing idempotency, rollback, concurrency fencing, or boundary contracts."
    },
    {
      "id": "V12_3_PURPOSE_IFC",
      "name": "Purpose-Compiled Information-Flow Non-Interference (IFC)",
      "domain": "Security/IFC",
      "paperRef": "arXiv:2610.16414 (ICSE 2026)",
      "command": "shipwright guard ifc --demo",
      "detail": "4-level integrity lattice + live Z3 PROVED_NON_INTERFERENT theorem blocking untrusted data at privileged sinks."
    },
    {
      "id": "V12_4_ASSURANCE_ENVELOPE",
      "name": "Pre-Flight Verified Assurance Envelopes",
      "domain": "Security/IFC",
      "paperRef": "arXiv:2609.16302",
      "command": "shipwright guard envelope --demo",
      "detail": "Z3-proved autonomy ceiling (AUTO_MERGE -> DENY) with monotonic mid-run tightening on anomalies."
    },
    {
      "id": "V12_5_CAUSELY_SCM",
      "name": "Causely OTLP <-> AST <-> Commit Structural Causal Engine",
      "domain": "Systems/Causal",
      "paperRef": "arXiv:2605.18327",
      "command": "shipwright sre causal --demo",
      "detail": "Counterfactual do(node) root-cause isolation suppressing cascading symptoms and cutting investigation tokens."
    },
    {
      "id": "V12_6_SEMANTIC_CRDT",
      "name": "Symbol-Addressed Semantic AST-CRDT Workspace",
      "domain": "Systems/Causal",
      "paperRef": "arXiv:2608.23740",
      "command": "shipwright merge-train crdt --demo",
      "detail": "Vector-clock AST symbol merge oracle broadcasting live ContractDelta updates and catching drift before merge."
    },
    {
      "id": "V12_7_EFFECT_KERNEL_REPLAY",
      "name": "Algebraic Effect-Typed Capability Kernel & Time-Travel Replay",
      "domain": "Architecture/Evolution",
      "paperRef": "ADR-0037",
      "command": "shipwright replay effect --demo",
      "detail": "Compile-time capability declarations with 100% offline zero-LLM deterministic trace replay and divergence bisection."
    },
    {
      "id": "V12_8_TOPOLOGY_OUROBOROS",
      "name": "Anti-Homogenization Topology & Kernel-Locked Ouroboros Evolver",
      "domain": "Architecture/Evolution",
      "paperRef": "arXiv:2609.13890 · arXiv:2610.09824 · arXiv:2611.38501",
      "command": "shipwright evolve-harness ouroboros --demo",
      "detail": "Minimum-cost topology routing + Jaccard clone re-seeding + bounded self-evolution with immutable safety kernel lock."
    }
  ]
},
{
  "version": "v13",
  "facts": {
    "adr": "ADR-0038",
    "generation": "ai-research-v39-verified-autonomy",
    "sourceRepo": "sethdford/ai-research@v39.1.0"
  },
  "counters": [
    "specLocksCreated",
    "specLocksVerified",
    "preregArmsAudited",
    "liveGateMutationsKilled",
    "liveGateMutationKillRatePct",
    "statementProbesRun",
    "vacuousSpecsBlocked",
    "dualKernelChecks",
    "lratProofsVerified",
    "debruijnAstChecks",
    "invariantProbesPassed",
    "autoSpecRepairsSynthesized",
    "droBoundsCertified"
  ],
  "engines": [
    {
      "id": "V13_1_HONESTY_LOCK_MUTATOR",
      "name": "Pre-Execution Spec Lock, Eval-Arm Accountability & Live Gate Mutator",
      "sourceTrack": "honesty-kit",
      "command": "shipwright guard lock --demo && shipwright eval mutate-gates",
      "detail": "L1/L5/L6 spec locks, 100% prereg-arms vs results-verdicts accounting, and 10/10 live production gate mutation harness (0% FPR)."
    },
    {
      "id": "V13_2_STATEMENT_PROBE_B1_B8",
      "name": "Live Z3 Statement #probe & B1–B8 Unseen-Session Claim Gate",
      "sourceTrack": "verified-claims-pipeline",
      "command": "shipwright spec probe --demo",
      "detail": "3-query Z3 QF_LIA non-triviality #probe (VACUOUS/TRIVIAL/REFUTED/NON_TRIVIAL) plus all 8 unseen-session B1–B8 bypass defenses."
    },
    {
      "id": "V13_3_RUST_DUAL_KERNEL_LRAT",
      "name": "Zero-Crate Rust Dual-Kernel Verifier & Independent RUP LRAT Checker",
      "sourceTrack": "dual-kernel-rs · lean4export-fidelity-audit · TrieLRAT",
      "command": "shipwright prove dual-kernel --self-test",
      "detail": "Offline-compiled std-only Rust verifier (27/27 self-test, 0 FP/FN, FIPS 180-4 SHA-256) paired with independent RUP LRAT UNSAT checker."
    },
    {
      "id": "V13_4_DEBRUIJN_AST_PROBES",
      "name": "De Bruijn Pre-Order AST Alpha-Canonicalizer & Dynamic invariant_probes",
      "sourceTrack": "agent-research-oversight",
      "command": "shipwright eval probes --demo",
      "detail": "Zero-dep De Bruijn AST with pure helper beta-reduction (60-case multi-domain fuzzer: 0/30 FPR, 30/30 TPR) and no-diff baseline probes."
    },
    {
      "id": "V13_5_AUTOSPEC_FIX_CEGAR",
      "name": "AutoSpec-Fix Deterministic Counterexample Witness Synthesis & CEGAR",
      "sourceTrack": "autospec-fix",
      "command": "shipwright spec repair --demo",
      "detail": "Synthesizes concrete failing witnesses, contract repair patches, and CEGAR directives directly from failed #probe/satisficing/B1–B8 gates."
    },
    {
      "id": "V13_6_WASSERSTEIN_DRO_TAILCVAR",
      "name": "Exact Wasserstein-1 DRO TailCVaR & Z3 QF_LRA Continuous Drift Prover",
      "sourceTrack": "dro-portfolio-lean (Mathlib Remark 6.6 & RU.lean)",
      "command": "shipwright canary dro --demo",
      "detail": "Rockafellar–Uryasev empirical CVaR + Remark 6.6 epsilon/alpha shift guarding BATS budgets & Canary SLO rollbacks with live Z3 QF_LRA."
    }
  ]
},
];

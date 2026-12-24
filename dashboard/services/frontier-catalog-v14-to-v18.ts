/** What versions v14 to v18 ship: one card on the dashboard for each. Data only. */
import type { FrontierVersion } from "./frontier-versions.js";

export const LATE_VERSIONS: readonly FrontierVersion[] = [
{
  "version": "v14",
  "facts": {
    "adr": "ADR-0039",
    "generation": "lean4-and-machine-level-tcb"
  },
  "counters": [
    "cicProofsChecked",
    "leanKernelRuns",
    "leanTheoremsProved",
    "bitvecProofsCertified",
    "lratCertsSynthesized",
    "elfBinariesVerified",
    "sandboxSelfTestsPassed",
    "seccompBpfProved",
    "nativeTcbChecks"
  ],
  "engines": [
    {
      "id": "V14_1_RUST_CIC_KERNEL",
      "name": "Zero-Crate Rust Full Dependent-Type (CIC) Kernel Verifier",
      "layer": "lean4-kernel",
      "command": "shipwright prove dual-kernel --cic-self-test",
      "detail": "Independent Rust CIC type-checker (universe algebra, WHNF β/δ/ζ, η-conversion, Prop proof-irrelevance, incremental env; 15/15 CIC + 27/27 fidelity, 0 FP/FN)."
    },
    {
      "id": "V14_2_LEAN4_TCB_PROOFS",
      "name": "Real Lean 4 Machine-Checked ShipwrightKernel TCB Proofs",
      "layer": "lean4-kernel",
      "command": "shipwright prove lean",
      "detail": "25/25 zero-sorry Lean 4.37.1 (--trust=0) theorems proving FenceToken, IfcLattice non-interference, DRO Remark 6.6 ceiling soundness & LRAT soundness."
    },
    {
      "id": "V14_3_QFBV_BITVEC_LRAT",
      "name": "Bit-Exact QF_BV Machine-Word Prover & Bit-Blasted LRAT Synthesizer",
      "layer": "bit-vector",
      "command": "shipwright prove bitvec",
      "detail": "Live Z3 QF_BV verification of u32/i32/u64 overflow, underflow, truncation, and shift-width UB paired with 28-step independently checked bit-blasted RUP LRAT proofs."
    },
    {
      "id": "V14_4_ELF64_X86_VERIFIER",
      "name": "Zero-Crate Rust ELF64 & x86-64 Machine-Code Verifier",
      "layer": "elf64-x86_64",
      "command": "shipwright prove binary",
      "detail": "Program-Header-authoritative ELF64 parser enforcing PIE, Full RELRO, NX stack, W^X, zero RPATH/forbidden imports, PT_LOAD PF_X trap opcode scan & SHA-256 Merkle root (7/7)."
    },
    {
      "id": "V14_5_SECCOMP_BPF_SANDBOX",
      "name": "Linux Kernel seccomp-bpf Machine-Code Sandbox & Z3 QF_BV BPF Proof",
      "layer": "linux-seccomp-bpf",
      "command": "shipwright guard sandbox",
      "detail": "Native Rust 46-insn seccomp-bpf + Landlock blocking x32 ABI, 7 socket domains, and 30 syscalls (EPERM/KILL), formally proved leak-free across 2^96 inputs by Z3 QF_BV."
    },
    {
      "id": "V14_6_NATIVE_RUST_TCB",
      "name": "Minimal Zero-Crate Native Rust TCB Kernel & Cross-Attestation",
      "layer": "native-tcb",
      "command": "shipwright prove tcb",
      "detail": "Zero-JS-runtime native Rust TCB mirroring all 4 Lean 4 modules (12/12), pre-exec ELF64 audited, executed under seccomp-bpf and bit-exact cross-attested."
    }
  ]
},
{
  "version": "v15",
  "facts": {
    "adr": "ADR-0040",
    "generation": "closed-loop-lean4-cic-cet-hermetic-pq-receipts"
  },
  "counters": [
    "lean4CicBridgesVerified",
    "lean4CicTheoremsRechecked",
    "cetBinariesAudited",
    "hermeticSandboxesVerified",
    "machineReceiptsSigned"
  ],
  "engines": [
    {
      "id": "V15_1_LEAN4_CIC_BRIDGE",
      "name": "Closed-Loop Lean 4.37.1 -> ExportCic -> Zero-Crate Rust CIC Bridge",
      "layer": "lean4-cic-bridge",
      "command": "shipwright prove dual-kernel --lean4-bridge",
      "detail": "Compiles real ShipwrightKernel/CicExportable.lean (--trust=0), exports compiled Lean 4 Environment AST to lean4export v3.0 wire stream, and re-typechecks all 9 decls / 8 theorems independently in zero-crate Rust CIC."
    },
    {
      "id": "V15_2_CET_AND_HERMETIC_SANDBOX",
      "name": "ELF64 Hardware Intel CET (IBT/SHSTK) & Hermetic Namespace/RLimit Sandbox",
      "layer": "cet-hermetic-isolation",
      "command": "shipwright guard sandbox --hermetic && shipwright prove binary --require-cet",
      "detail": "Audits PT_GNU_PROPERTY Intel CET IBT/SHSTK, endbr64 landing pads, and ROP gadget density while enforcing POSIX setrlimit (RLIMIT_CORE=0, NOFILE, FSIZE) + Linux unshare(CLONE_NEWUSER|CLONE_NEWNET) prior to seccomp-bpf."
    },
    {
      "id": "V15_3_PQ_MACHINE_PROOF_RECEIPTS",
      "name": "Sealed Machine ProofReceipts",
      "layer": "pq-machine-receipt",
      "command": "shipwright prove attest --json",
      "detail": "Binds live Lean 4 theorems, Lean 4 -> Rust CIC export SHA-256, Z3 QF_BV + 28-step LRAT, ELF64 Merkle root, hermetic rlimit+seccomp-bpf proof, and native Rust TCB SHA-256 into one receipt sealed with this machine's key (ADR-0044)."
    }
  ]
},
{
  "version": "v16",
  "facts": {
    "adr": "ADR-0041",
    "generation": "universal-verified-autonomous-control-plane"
  },
  "counters": [
    "opsRemediationsProved",
    "dataPipelinesProved",
    "iacPlansProved",
    "supplyChainReleasesProved",
    "migrationsProved",
    "complianceBundlesSigned"
  ],
  "engines": [
    {
      "id": "V16_1_OPS_AIOPS",
      "name": "Pack 1: Autonomous Operations & AIOps Remediation",
      "domain": "ops-aiops",
      "command": "shipwright ops demo --json",
      "detail": "Z3 QF_LIA blast-radius, quorum, traffic-shift & cost proofs paired with F10-fenced OpsWriter (FenceToken + IdempotencyKey) and automatic inverse rollbacks."
    },
    {
      "id": "V16_2_DATA_PIPELINES",
      "name": "Pack 2: Verified Data & Analytics Pipelines",
      "domain": "data-pipelines",
      "command": "shipwright data demo --json",
      "detail": "Schema-evolution widening checks, Z3 column-level PUBLIC/INTERNAL/PII/PCI non-interference with SHA-256 declassifiers, Shadow-Twin drift bounds & F10 DataWriter."
    },
    {
      "id": "V16_3_IAC_FINOPS",
      "name": "Pack 3: IaC Policy Verifier & Cloud FinOps",
      "domain": "iac-finops",
      "command": "shipwright iac demo --json",
      "detail": "Z3 QF_LIA Terraform & Kubernetes security proofs (zero IAM wildcards, public S3 buckets, open DB ports, privileged pods) plus p99-headroom FinOps right-sizing."
    },
    {
      "id": "V16_4_SUPPLY_CHAIN",
      "name": "Pack 4: Zero-Trust Supply-Chain & Binary Release",
      "domain": "supply-chain",
      "command": "shipwright supply-chain demo --json",
      "detail": "CycloneDX SBOM & lockfile pinning, live Rust ELF64 binary-verifier-rs audit, hermetic seccomp-bpf + RLIMIT_CORE=0 sandbox, and 67-chain WOTS-SHA256-w16 attestation."
    },
    {
      "id": "V16_5_DB_MIGRATIONS",
      "name": "Pack 5: Zero-Downtime Database & Schema Migrations",
      "domain": "db-migrations",
      "command": "shipwright migrate demo --json",
      "detail": "Z3 expand-contract DDL lock-safety proof, live dual-version (N-1 / N+1) SQLite query verification, mandatory rollback SQL, and F10-fenced MigrationWriter."
    },
    {
      "id": "V16_6_MLOPS_COMPLIANCE",
      "name": "Pack 6: MLOps Release Gate & Regulated Compliance",
      "domain": "mlops-compliance",
      "command": "shipwright comply demo --json",
      "detail": "Honesty Lock ML/LLM release gate (zero silent arm drops + paired sign-test), Z3 financial double-entry conservation proof, and WOTS-signed SOC 2 / ISO 27001 / HIPAA bundles."
    }
  ]
},
{
  "version": "v17",
  "facts": {
    "adr": "ADR-0042",
    "generation": "distributed-zk-runtime-federated-mesh"
  },
  "counters": [
    "protocolProofsPassed",
    "zkProofsVerified",
    "runtimeAttestationsPassed",
    "contractsProved",
    "meshHandoffsVerified"
  ],
  "engines": [
    {
      "id": "V17_1_PROTOCOL_BMC",
      "name": "Pillar 1: Bounded Temporal & Distributed Protocol BMC",
      "pillar": "protocol-bmc",
      "command": "shipwright protocol demo --json",
      "detail": "Multi-step Z3 QF_LIA Bounded Model Checker proving Shipwright F10 lease split-brain impossibility and distributed saga invariants with step-by-step counterexample traces."
    },
    {
      "id": "V17_2_ZK_DISCLOSURE",
      "name": "Pillar 2: Zero-Knowledge Selective-Disclosure Audit Proofs",
      "pillar": "zk-disclosure",
      "command": "shipwright zk demo --json",
      "detail": "Salted SHA-256 Merkle commitment tree + Fiat-Shamir challenge + 67-chain WOTS-SHA256-w16 root signature proving compliance offline with zero confidential secret leakage."
    },
    {
      "id": "V17_3_RUNTIME_GUARD",
      "name": "Pillar 3: Live Rust runtime-guard-rs & Drift-to-Rollback Loop",
      "pillar": "runtime-guard",
      "command": "shipwright runtime demo --json",
      "detail": "Zero-crate Rust TCB binary #5 verifying live binary/config SHA-256 & Linux posture, paired with Z3 QF_LIA rollback quorum proofs and F10-fenced quarantine."
    },
    {
      "id": "V17_4_ENTERPRISE_CONNECTORS",
      "name": "Pillar 4: Real Enterprise Connectors (TF JSON, K8s, CycloneDX 1.6, Alertmanager)",
      "pillar": "enterprise-connectors",
      "command": "shipwright iac verify --file plan.json",
      "detail": "Native ingestion for terraform show -json, kubectl get -o json snapshots, Cargo.lock/package-lock.json/bun.lock -> CycloneDX 1.6 SBOMs, and Alertmanager/PagerDuty v3 webhooks."
    },
    {
      "id": "V17_5_CONTRACT_PROVER",
      "name": "Pillar 5: Formal API / Protobuf Liskov Compatibility Prover",
      "pillar": "contract-prover",
      "command": "shipwright contract demo --json",
      "detail": "OpenAPI, JSON Schema & Protobuf (.proto) parser + Z3 QF_LIA Liskov subtyping prover blocking precondition narrowing, postcondition widening, and wire-tag breakage."
    },
    {
      "id": "V17_6_FEDERATED_MESH",
      "name": "Pillar 6: Federated Multi-Repo Proof Mesh & Proof-Carrying A2A",
      "pillar": "federated-mesh",
      "command": "shipwright mesh demo --json",
      "detail": "Merkle-chained Fleet Proof Registry with transitive cross-repo dependency attestation and WOTS-signed Proof-Carrying A2A v1.0 task handoffs."
    }
  ]
},
{
  "version": "v18",
  "facts": {
    "adr": "ADR-0043",
    "generation": "inductive-zk-enclave-compositional-autopilot",
    "rustTcbBinaries": 6
  },
  "counters": [
    "inductiveProofsPassed",
    "zkCircuitsProved",
    "enclaveLogsVerified",
    "compositionsProved",
    "chaosInvariantsSynthesized",
    "autopilotLoopsProved"
  ],
  "engines": [
    {
      "id": "V18_1_K_INDUCTION_LEAN4",
      "name": "Pillar 1: Unbounded k-Induction + Lean 4 Proof Export",
      "pillar": "k-induction-lean4",
      "command": "shipwright protocol --inductive --json",
      "detail": "Proves F10 Lease and Distributed Saga invariants for ALL t ∈ ℕ via Z3 QF_LIA k-induction and zero-sorry Lean 4 theorem unbounded_no_split_brain."
    },
    {
      "id": "V18_2_ZK_PROVER_RS",
      "name": "Pillar 2: True Arithmetic ZK Proofs (Zero-Crate Rust zk-prover-rs)",
      "pillar": "zk-circuits-rs",
      "command": "shipwright zk --circuit --json",
      "detail": "Zero-crate Rust TCB binary #6 implementing 255-bit Pedersen homomorphic conservation + Fiat-Shamir Schnorr PoK + 16-bit CDS 1-out-of-2 OR SLO range proofs."
    },
    {
      "id": "V18_3_RFC6962_ENCLAVE",
      "name": "Pillar 3: RFC 6962 Transparency Log & Hardware Enclave Verifier",
      "pillar": "enclave-transparency",
      "command": "shipwright enclave demo --json",
      "detail": "Exact RFC 6962 §2.1 inclusion & consistency proofs (oldRoot ⊑ newRoot) and an integrity and measurement check for AMD SEV-SNP / Intel TDX / AWS Nitro / TPM 2.0 quotes (the vendor signature is not checked)."
    },
    {
      "id": "V18_4_ASSUME_GUARANTEE",
      "name": "Pillar 4: Assume-Guarantee Compositional Multi-Service Verifier",
      "pillar": "assume-guarantee",
      "command": "shipwright compose demo --json",
      "detail": "Verifies microservice DAG end-to-end SLO latency, auth-level monotonicity, RPS amplification, and cascading retry-storm caps via Z3 QF_LIA."
    },
    {
      "id": "V18_5_CHAOS_SYNTHESIZER",
      "name": "Pillar 5: Adversarial Chaos-to-Invariant Synthesizer (ddmin + Z3)",
      "pillar": "chaos-synthesizer",
      "command": "shipwright chaos demo --json",
      "detail": "Injects stale-epoch, clock-skew, WAL corruption, and MCP exfil faults, shrinks traces with ddmin, and proves synthesized Z3 guards eliminate the fault class (sat -> unsat)."
    },
    {
      "id": "V18_6_PROOF_AUTOPILOT",
      "name": "Pillar 6: Live Closed-Loop Proof-Carrying Autopilot",
      "pillar": "proof-autopilot",
      "command": "shipwright autopilot demo --json",
      "detail": "Unifies shadow-DB Z3 migrations, Rust runtime-guard-rs drift, Z3+F10 fenced rollback, RFC 6962 consistency, and Rust zk-prover-rs conservation into one receipt, sealed only for real runs."
    }
  ]
},
];

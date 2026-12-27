/** What versions v13 to v15 ship: one card on the dashboard for each. Data only. */
import type { FrontierVersion } from "./frontier-catalog.js";

export const VERSIONS: readonly FrontierVersion[] = [
  {
    "version": "v13",
    "facts": {
      "adr": "ADR-0038",
      "generation": "ai-research-v39-verified-autonomy",
      "sourceRepo": "sethdford/ai-research@v39.1.0"
    },
    "counters": [
      "liveGateMutationsKilled",
      "liveGateMutationKillRatePct",
      "dualKernelChecks",
      "lratProofsVerified",
      "debruijnAstChecks",
      "invariantProbesPassed"
    ],
    "engines": [
      {
        "id": "V13_1_LIVE_GATE_MUTATOR",
        "name": "Live Gate Mutator",
        "sourceTrack": "honesty-kit",
        "command": "shipwright eval mutate-gates",
        "detail": "Breaks 10 production gates on purpose, one at a time, and checks that each break is caught."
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
      }
    ]
  },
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
        "id": "V15_2_ELF64_CET",
        "name": "ELF64 Hardware Intel CET (IBT/SHSTK) Audit",
        "layer": "cet",
        "command": "shipwright prove binary --require-cet",
        "detail": "Audits PT_GNU_PROPERTY Intel CET IBT/SHSTK, endbr64 landing pads, and ROP gadget density."
      },
      {
        "id": "V15_3_PQ_MACHINE_PROOF_RECEIPTS",
        "name": "Sealed Machine ProofReceipts",
        "layer": "pq-machine-receipt",
        "command": "shipwright prove attest --json",
        "detail": "Binds live Lean 4 theorems, Lean 4 -> Rust CIC export SHA-256, Z3 QF_BV + 28-step LRAT, ELF64 Merkle root, hermetic rlimit+seccomp-bpf proof, and native Rust TCB SHA-256 into one receipt sealed with this machine's key (ADR-0044)."
      }
    ]
  }
];

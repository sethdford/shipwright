/**
 * Shipwright v17.0 (ADR-0042): Thin CLI commands for the 5 new Distributed/ZK/Runtime/Contract/Mesh
 * Frontier Engines (`protocol`, `zk`, `runtime`, `contract`, `mesh`).
 */
import { runZkCommand } from "../../contexts/governance";
import { runMeshCommand } from "../../contexts/integrations";
import { runRuntimeCommand } from "../../contexts/orchestration";
import { runContractCommand, runProtocolCommand } from "../../contexts/quality";
import type { Command } from "../command";

export const protocolCommand: Command = {
  name: "protocol",
  aliases: [],
  summary:
    "Bounded Temporal & Distributed Protocol Prover — multi-step Z3 BMC with counterexample traces",
  usage: "shipwright protocol <verify --file protocol.json | demo> [--steps K] [--json]",
  run(args, ctx) {
    return runProtocolCommand(args, ctx.workspace(), ctx.io);
  },
};

export const zkCommand: Command = {
  name: "zk",
  aliases: [],
  summary: "Selective-Disclosure Audit Proofs — salted Merkle commitments, sealed by a trusted key",
  usage:
    "shipwright zk <prove [--bundle file.json] [--disclose k1,k2] [--out proof.json] | verify --proof file.json | demo> [--json]",
  moreFlags: ["--receipt <file>"],
  run(args, ctx) {
    return runZkCommand(args, ctx.workspace(), ctx.io);
  },
};

export const runtimeCommand: Command = {
  name: "runtime",
  aliases: [],
  summary:
    "Continuous Runtime Attestation & Drift-to-Rollback — Rust runtime-guard-rs + Z3 quorum + F10",
  usage:
    "shipwright runtime <attest --file target | watch --file target --expected-sha256 hex | demo> [--json]",
  run(args, ctx) {
    return runRuntimeCommand(args, ctx.workspace(), ctx.durability(), ctx.io);
  },
};

export const contractCommand: Command = {
  name: "contract",
  aliases: [],
  summary:
    "Formal API / Wire-Protocol & Liskov Compatibility Prover — OpenAPI, JSON Schema, Protobuf -> Z3",
  usage: "shipwright contract <verify --base old --head new | demo> [--json]",
  run(args, ctx) {
    return runContractCommand(args, ctx.workspace(), ctx.io);
  },
};

export const meshCommand: Command = {
  name: "mesh",
  aliases: [],
  summary: "Federated Multi-Repo Proof-Carrying Mesh — Merkle Fleet Registry & sealed A2A handoffs",
  usage:
    "shipwright mesh <verify-handoff --file handoff.json | seal --file handoff.json | demo [--out file.json]> [--json]",
  run(args, ctx) {
    return runMeshCommand(args, ctx.workspace(), ctx.io);
  },
};

export const v17FrontierCommands: readonly Command[] = [
  protocolCommand,
  zkCommand,
  runtimeCommand,
  contractCommand,
  meshCommand,
];

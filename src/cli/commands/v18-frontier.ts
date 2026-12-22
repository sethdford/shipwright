/**
 * Shipwright v18.0 (ADR-0043): Thin CLI commands for the 4 new Deep-Frontier Engines
 * (`enclave`, `compose`, `chaos`, `autopilot`) complementing `protocol --inductive`
 * and `zk --circuit`.
 */
import { runAutopilotCommand } from "../../contexts/delivery";
import { runEnclaveCommand } from "../../contexts/governance";
import { runComposeCommand } from "../../contexts/orchestration";
import { runChaosCommand } from "../../contexts/quality";
import type { Command } from "../command";

export const enclaveCommand: Command = {
  name: "enclave",
  aliases: [],
  summary:
    "RFC 6962 Transparency Log & Hardware Attestation Quote Verifier (SEV-SNP / TDX / Nitro / TPM2)",
  usage:
    "shipwright enclave <verify-quote --file quote.json --expected-measurement sha256 | demo [--out quote.json]> [--json]",
  run(args, ctx) {
    return runEnclaveCommand(args, ctx.workspace(), ctx.io);
  },
};

export const composeCommand: Command = {
  name: "compose",
  aliases: [],
  summary:
    "Assume-Guarantee Compositional Multi-Service Verifier — Z3 QF_LIA SLO, auth & retry-storm proofs",
  usage: "shipwright compose <verify --file topology.json | demo> [--json]",
  run(args, ctx) {
    return runComposeCommand(args, ctx.workspace(), ctx.io);
  },
};

export const chaosCommand: Command = {
  name: "chaos",
  aliases: [],
  summary:
    "Adversarial Chaos-to-Invariant Synthesizer — ddmin trace shrinking & Z3 regression guard proofs",
  usage: "shipwright chaos <run [--scenario id] | demo> [--json]",
  run(args, ctx) {
    return runChaosCommand(args, ctx.workspace(), ctx.io);
  },
};

export const autopilotCommand: Command = {
  name: "autopilot",
  aliases: [],
  summary:
    "Closed-Loop Proof-Carrying Autopilot — shadow DB + runtime-guard-rs + Z3 F10 rollback + RFC 6962 + zk-prover-rs",
  usage:
    "shipwright autopilot <run [--out receipt.json] | verify --file receipt.json | demo> [--json]",
  run(args, ctx) {
    return runAutopilotCommand(args, ctx.workspace(), ctx.durability(), ctx.io);
  },
};

export const v18FrontierCommands: readonly Command[] = [
  enclaveCommand,
  composeCommand,
  chaosCommand,
  autopilotCommand,
];

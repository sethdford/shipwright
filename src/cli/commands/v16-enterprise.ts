/**
 * Shipwright v16.0 (ADR-0041): Thin CLI commands for the 6 Enterprise Domain Packs
 * (`ops`, `data`, `iac`, `supply-chain`, `migrate`, `comply`).
 */
import { runMigrateCommand } from "../../contexts/delivery";
import { runComplyCommand, runIacCommand } from "../../contexts/governance";
import { runOpsCommand } from "../../contexts/orchestration";
import { runDataCommand, runSupplyChainCommand } from "../../contexts/quality";
import type { Command } from "../command";

const CHECKS_ONLY =
  "Shipwright checks such a plan with `verify`; carry it out with your own tools (ADR-0070).";

export const opsCommand: Command = {
  name: "ops",
  aliases: [],
  summary:
    "Checks a planned fix in production against its limits (blast radius, quorum, cost) with Z3",
  usage:
    "shipwright ops <verify [--file alert.json | --target svc --namespace ns --replicas N]|demo> [--json]",
  moreFlags: ["--metric <name>", "--observed <n>", "--threshold <n>"],
  notBuilt: { apply: CHECKS_ONLY, rollback: CHECKS_ONLY },
  run(args, ctx) {
    return runOpsCommand(args, ctx.workspace(), ctx.durability(), ctx.io);
  },
};

export const dataCommand: Command = {
  name: "data",
  aliases: [],
  summary: "Verified Data Pipelines — schema evolution and Z3 proofs that no personal data leaks",
  usage: "shipwright data <verify [--file pipeline.json]|demo> [--json]",
  notBuilt: { backfill: CHECKS_ONLY },
  run(args, ctx) {
    return runDataCommand(args, ctx.workspace(), ctx.durability(), ctx.io);
  },
};

export const iacCommand: Command = {
  name: "iac",
  aliases: [],
  summary: "Infrastructure-as-Code Policy Verifier (Terraform/K8s Z3) & Cloud FinOps right-sizing",
  usage: "shipwright iac <verify [--file main.tf|deploy.yaml|plan.json]|finops|demo> [--json]",
  run(args, ctx) {
    return runIacCommand(args, ctx.workspace(), ctx.io);
  },
};

export const supplyChainCommand: Command = {
  name: "supply-chain",
  aliases: [],
  summary:
    "Zero-Trust Supply-Chain — SBOM/lockfile, ELF64 audit, hermetic sandbox & sealed receipt",
  usage:
    "shipwright supply-chain <verify --receipt file.json | attest [--out file.json] | demo> [--json]",
  subcommands: ["verify", "attest", "demo"],
  run(args, ctx) {
    return runSupplyChainCommand(args, ctx.workspace(), ctx.io);
  },
};

export const migrateCommand: Command = {
  name: "migrate",
  aliases: [],
  summary: "Zero-Downtime Database Migrations — Z3 expand-contract proofs for a migration file",
  usage:
    "shipwright migrate <verify [--file mig.sql --phase expand|backfill|contract]|demo> [--json]",
  notBuilt: { apply: CHECKS_ONLY },
  run(args, ctx) {
    return runMigrateCommand(args, ctx.workspace(), ctx.durability(), ctx.io);
  },
};

export const complyCommand: Command = {
  name: "comply",
  aliases: [],
  summary:
    "Seal SOC 2 / ISO 27001 / HIPAA evidence files, an ML release gate and a ledger check into one bundle",
  usage:
    "shipwright comply <verify --bundle file.json | bundle --evidence evidence.json [--out file.json] | demo> [--json]",
  run(args, ctx) {
    return runComplyCommand(args, ctx.workspace(), ctx.io);
  },
};

export const v16EnterpriseCommands: readonly Command[] = [
  opsCommand,
  dataCommand,
  iacCommand,
  supplyChainCommand,
  migrateCommand,
  complyCommand,
];

/**
 * Shipwright v16.0 (ADR-0041): Thin CLI commands for the 6 Enterprise Domain Packs
 * (`ops`, `data`, `iac`, `supply-chain`, `migrate`, `comply`).
 */
import { runMigrateCommand } from "../../contexts/delivery";
import { runComplyCommand, runIacCommand } from "../../contexts/governance";
import { runOpsCommand } from "../../contexts/orchestration";
import { runDataCommand, runSupplyChainCommand } from "../../contexts/quality";
import type { Command } from "../command";

export const opsCommand: Command = {
  name: "ops",
  aliases: [],
  summary: "Autonomous Operations & AIOps — Z3 blast-radius proofs and F10-fenced remediation",
  usage:
    "shipwright ops <verify [--file alert.json | --target svc --namespace ns --replicas N]|plan|apply|rollback|demo> [--json]",
  moreFlags: ["--metric <name>", "--observed <n>", "--threshold <n>"],
  run(args, ctx) {
    return runOpsCommand(args, ctx.workspace(), ctx.durability(), ctx.io);
  },
};

export const dataCommand: Command = {
  name: "data",
  aliases: [],
  summary: "Verified Data Pipelines — schema evolution, Z3 PII IFC proofs, and F10 backfill",
  usage: "shipwright data <verify [--file pipeline.json]|ifc|shadow|backfill|demo> [--json]",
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
  summary:
    "Zero-Downtime Database Migrations — Z3 expand-contract proofs, dual-version SQLite & F10 apply",
  usage:
    "shipwright migrate <verify [--file mig.sql --phase expand|backfill|contract]|shadow|apply|demo> [--json]",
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

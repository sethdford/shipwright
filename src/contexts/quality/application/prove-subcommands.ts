/**
 * Shipwright v13/v14 subcommand dispatcher for `shipwright prove <subcommand>`.
 * Keeps `prove.ts` strictly within F7 file-size limits as formal backends expand.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { runProveBinary } from "./binary-verifier-cli";
import { runProveBitvec } from "./bitvec-cli";
import { runProveDualKernel } from "./dual-kernel-cli";
import { runProveLean } from "./lean-prover-cli";
import { runProveAttest } from "./machine-receipt-cli";
import { runProveSandbox } from "./sandbox-cli";
import { runProveTcb } from "./tcb-kernel-cli";

export interface ProveSubcommandIO {
  out(line: string): void;
  err(line: string): void;
}

export async function dispatchProveSubcommand(
  args: readonly string[],
  ws: WorkspaceStore,
  io: ProveSubcommandIO,
): Promise<number | null> {
  if (args[0] === "dual-kernel") return runProveDualKernel(args.slice(1), ws, io);
  if (args[0] === "lean") return runProveLean(args.slice(1), ws, io);
  if (args[0] === "bitvec") return runProveBitvec(args.slice(1), ws, io);
  if (args[0] === "binary") return runProveBinary(args.slice(1), ws, io);
  if (args[0] === "sandbox") return runProveSandbox(args.slice(1), ws, io);
  if (args[0] === "tcb") return runProveTcb(args.slice(1), ws, io);
  if (args[0] === "attest") return runProveAttest(args.slice(1), ws, io);
  const word = args[0];
  if (!word || word.startsWith("-")) return null;
  io.err(`✗ Nothing was proved: "${word}" is not a proof. See: shipwright prove --help`);
  return 1;
}

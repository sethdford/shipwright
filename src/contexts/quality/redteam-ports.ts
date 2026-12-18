/** Ports for `shipwright redteam` (F2 — application depends on ports only). */
import type { PocExecutionResult } from "./domain/redteam";
import type { SupplyChainAsset } from "./domain/supply-chain";

export interface RedteamPort {
  gitDiff(baseRef: string): Promise<string>;
  runSandboxedPoc(command: string): Promise<PocExecutionResult>;
  listSupplyChainAssets(): Promise<readonly SupplyChainAsset[]>;
  readText(path: string): Promise<string | null>;
  writeText(path: string, text: string): Promise<void>;
  nowIso(): string;
  recordEvent(type: string, data: Readonly<Record<string, unknown>>): Promise<void>;
}

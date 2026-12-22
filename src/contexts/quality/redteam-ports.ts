/** Ports for `shipwright redteam` (F2 — application depends on ports only). */
import type { PocExecutionResult } from "./domain/redteam";
import type { SupplyChainAsset } from "./domain/supply-chain";

export interface RedteamPort {
  /** The change since `baseRef`, or null when git could not tell (not a repository, unknown ref). */
  gitDiff(baseRef: string): Promise<string | null>;
  runSandboxedPoc(command: string): Promise<PocExecutionResult>;
  listSupplyChainAssets(): Promise<readonly SupplyChainAsset[]>;
  readText(path: string): Promise<string | null>;
  writeText(path: string, text: string): Promise<void>;
  nowIso(): string;
  recordEvent(type: string, data: Readonly<Record<string, unknown>>): Promise<void>;
}

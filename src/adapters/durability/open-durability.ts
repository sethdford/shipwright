import { join } from "node:path";
import type { Durability } from "../../shared/kernel/durability";
import { err, ok, type Result } from "../../shared/kernel/result";
import { resolvePaths } from "../paths";
import { LazyDurability } from "./lazy-durability";
import { PostgresDurability } from "./postgres";
import { SqliteDurability } from "./sqlite";

type Env = Readonly<Record<string, string | undefined>>;

export type DeploymentMode = "m1" | "m2" | "m3";

/** Where the state of a deployment lives: a file on this machine (M1, M2) or a shared server (M3). */
export type DurabilityConfig =
  | { readonly mode: "m1" | "m2"; readonly backend: "sqlite"; readonly path: string }
  | { readonly mode: DeploymentMode; readonly backend: "postgres"; readonly url: string };

export type ClosableDurability = Durability & { close(): void | Promise<void> };

const PG_URL_RE = /^postgres(?:ql)?:\/\/.+/i;

/**
 * Reads the deployment mode from the environment. A database address always means Postgres. What does
 * not make sense is an error: falling back to the local file would split the state in two.
 */
export function resolveDurabilityConfig(env: Env): Result<DurabilityConfig, string> {
  const mode = (env.SHIPWRIGHT_MODE ?? "").trim().toLowerCase();
  const url = (env.SHIPWRIGHT_DATABASE_URL ?? "").trim();
  if (!["", "m1", "m2", "m3"].includes(mode))
    return err(`Invalid SHIPWRIGHT_MODE "${mode}": expected m1, m2, or m3`);
  if (url && !PG_URL_RE.test(url))
    return err("SHIPWRIGHT_DATABASE_URL must start with postgres:// or postgresql://");
  if (mode === "m3" && !url)
    return err("SHIPWRIGHT_MODE=m3 needs SHIPWRIGHT_DATABASE_URL (postgres:// or postgresql://)");
  if (url)
    return ok({ mode: mode === "m1" || mode === "m2" ? mode : "m3", backend: "postgres", url });
  const path = join(resolvePaths(env).stateDir, "durability.db");
  return ok({ mode: mode === "m2" ? "m2" : "m1", backend: "sqlite", path });
}

/** True when other machines may use the same store. */
export function sharesDurability(env: Env): boolean {
  const config = resolveDurabilityConfig(env);
  return config.ok && config.value.backend === "postgres";
}

/** The store of this deployment. Throws when the environment does not say clearly which one. */
export function openDurability(env: Env): ClosableDurability {
  const config = resolveDurabilityConfig(env);
  if (!config.ok) throw new Error(config.error);
  if (config.value.backend === "sqlite") return SqliteDurability.open(config.value.path);
  const { url } = config.value;
  return new LazyDurability(async () => {
    const store = await PostgresDurability.connect(url);
    return { durability: store, close: () => store.close() };
  });
}

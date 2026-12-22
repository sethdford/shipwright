import { join } from "node:path";
import type { Durability } from "../../shared/kernel/durability";
import { err, ok, type Result } from "../../shared/kernel/result";
import { resolvePaths } from "../paths";
import { PostgresDurability } from "./postgres";
import { SqliteDurability } from "./sqlite";

export type DeploymentMode = "m1" | "m2" | "m3";

export interface DurabilityConfig {
  readonly mode: DeploymentMode;
  readonly backend: "sqlite" | "postgres";
  readonly sqlitePath?: string;
  readonly postgresUrl?: string;
}

export interface DurabilityHandle {
  readonly durability: Durability;
  readonly mode: DeploymentMode;
  readonly backend: "sqlite" | "postgres";
  close(): Promise<void>;
}

const PG_URL_RE = /^postgres(?:ql)?:\/\/.+/i;

function modeFor(rawMode: string, dbUrl: string): DeploymentMode {
  if (rawMode === "m1" || rawMode === "m2" || rawMode === "m3") return rawMode;
  if (dbUrl && PG_URL_RE.test(dbUrl)) return "m3";
  return "m1";
}

/**
 * Resolves deployment mode (M1 local SQLite, M2 server SQLite, M3 multi-machine Postgres) from env.
 * Fails closed if M3 is requested without a valid `postgres://` or `postgresql://` URL.
 */
export function resolveDurabilityConfig(
  env: Readonly<Record<string, string | undefined>>,
): Result<DurabilityConfig, string> {
  const rawMode = (env.SHIPWRIGHT_MODE ?? "").trim().toLowerCase();
  const dbUrl = (env.SHIPWRIGHT_DATABASE_URL ?? "").trim();

  if (rawMode && rawMode !== "m1" && rawMode !== "m2" && rawMode !== "m3") {
    return err(`Invalid SHIPWRIGHT_MODE "${rawMode}": expected m1, m2, or m3`);
  }

  const mode: DeploymentMode = modeFor(rawMode, dbUrl);

  if (mode === "m3" || (dbUrl && PG_URL_RE.test(dbUrl))) {
    if (!PG_URL_RE.test(dbUrl)) {
      return err(
        "SHIPWRIGHT_MODE=m3 requires SHIPWRIGHT_DATABASE_URL (postgres:// or postgresql://)",
      );
    }
    return ok({ mode, backend: "postgres", postgresUrl: dbUrl });
  }

  const sqlitePath = join(resolvePaths(env).stateDir, "durability.db");
  return ok({ mode, backend: "sqlite", sqlitePath });
}

/** Opens the configured durability store (M1/M2 SQLite or M3 PostgreSQL). */
export async function connectDurability(
  env: Readonly<Record<string, string | undefined>>,
): Promise<Result<DurabilityHandle, string>> {
  const cfg = resolveDurabilityConfig(env);
  if (!cfg.ok) return cfg;

  if (cfg.value.backend === "postgres") {
    const pg = await PostgresDurability.connect(cfg.value.postgresUrl as string);
    return ok({
      durability: pg,
      mode: cfg.value.mode,
      backend: "postgres",
      close: () => pg.close(),
    });
  }

  const sqlite = SqliteDurability.open(cfg.value.sqlitePath as string);
  return ok({
    durability: sqlite,
    mode: cfg.value.mode,
    backend: "sqlite",
    close: async () => {
      sqlite.close();
    },
  });
}

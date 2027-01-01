import type { RunDatabase } from "../../contexts/platform";
import { resolveDurabilityConfig } from "../durability/open-durability";
import { RunHistoryReader } from "../state/run-history-reader";
import { PostgresRunDatabase } from "./postgres-run-database";
import { SqliteRunDatabase } from "./sqlite-run-database";

/** The database of this deployment. Throws when the environment does not say clearly which one. */
export function buildRunDatabase(env: Readonly<Record<string, string | undefined>>): RunDatabase {
  const config = resolveDurabilityConfig(env);
  if (!config.ok) throw new Error(config.error);
  const history = () => RunHistoryReader.fromEnv(env).events();
  return config.value.backend === "postgres"
    ? new PostgresRunDatabase(config.value.url, history)
    : new SqliteRunDatabase(config.value.path, history);
}

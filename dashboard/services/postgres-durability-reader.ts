/** Names the store that holds the runs. The runs themselves come from `shipwright dashboard feed`. */
export interface DurabilityBackendInfo {
  readonly mode: "postgres" | "sqlite";
  readonly m3Enabled: boolean;
  readonly sanitizedTarget: string;
}

function resolvePostgresUrl(env: Record<string, string | undefined> = process.env): string | null {
  // Not DATABASE_URL: that is the project's own database.
  const trimmed = (env.SHIPWRIGHT_DATABASE_URL ?? "").trim();
  return /^postgres(ql)?:\/\//i.test(trimmed) ? trimmed : null;
}

export function sanitizePostgresUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.hostname}${parsed.port ? `:${parsed.port}` : ""}${parsed.pathname}`;
  } catch {
    return "postgres://<configured>";
  }
}

export function describeDurabilityBackend(
  sqlitePath: string,
  env: Record<string, string | undefined> = process.env,
): DurabilityBackendInfo {
  const pgUrl = resolvePostgresUrl(env);
  if (pgUrl) {
    return { mode: "postgres", m3Enabled: true, sanitizedTarget: sanitizePostgresUrl(pgUrl) };
  }
  return { mode: "sqlite", m3Enabled: false, sanitizedTarget: sqlitePath };
}

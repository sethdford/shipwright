import type { GithubAppAuth } from "../../contexts/integrations";
import type { AdapterError } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { trimEndChars } from "../../shared/kernel/text";

const INSTALLATION_ID_RE = /^[1-9]\d{0,19}$/;
const DEFAULT_API_BASE = "https://api.github.com";
const TIMEOUT_MS = 30_000;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class FetchGithubAppAuth implements GithubAppAuth {
  constructor(
    private readonly fetchFn: FetchLike = fetch,
    private readonly apiBase: string = DEFAULT_API_BASE,
  ) {}

  async mintInstallationToken(
    jwt: string,
    installationId: string,
  ): Promise<Result<string, AdapterError>> {
    const trimmedJwt = jwt.trim();
    if (!trimmedJwt) return err({ kind: "failed", message: "missing GitHub App JWT" });
    if (!INSTALLATION_ID_RE.test(installationId)) {
      return err({ kind: "failed", message: `invalid installation id: ${installationId}` });
    }
    const base = trimEndChars(this.apiBase, "/");
    const url = `${base}/app/installations/${installationId}/access_tokens`;
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${trimmedJwt}`,
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
        },
        body: "{}",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      return err({ kind: "failed", message: `request failed: ${message}` });
    }
    return parseTokenResponse(res);
  }
}

async function parseTokenResponse(res: Response): Promise<Result<string, AdapterError>> {
  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    return err({ kind: "failed", message: `HTTP ${res.status}: non-JSON response` });
  }
  if (
    res.ok &&
    payload !== null &&
    typeof payload === "object" &&
    typeof (payload as { token?: unknown }).token === "string" &&
    (payload as { token: string }).token.length > 0
  ) {
    return ok((payload as { token: string }).token);
  }
  const msg =
    payload !== null &&
    typeof payload === "object" &&
    typeof (payload as { message?: unknown }).message === "string"
      ? (payload as { message: string }).message
      : `HTTP ${res.status}`;
  return err({ kind: "failed", message: msg });
}

if (import.meta.main) {
  const installationId = Bun.argv[2] ?? "";
  const jwt = await new Response(Bun.stdin.stream()).text();
  const auth = new FetchGithubAppAuth();
  const result = await auth.mintInstallationToken(jwt, installationId);
  if (result.ok) {
    process.stdout.write(`${result.value}\n`);
    process.exit(0);
  }
  process.stderr.write(`${result.error.message}\n`);
  process.exit(1);
}

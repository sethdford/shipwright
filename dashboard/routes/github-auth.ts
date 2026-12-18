/** GitHub OAuth callback and PAT login handlers extracted from dashboard/server.ts. */

export interface GitHubAuthDeps {
  readonly dashboardRepo: string;
  readonly githubPat: string;
  readonly allowedPermissions: readonly string[];
  consumeOauthState(cookie: string | null, state: string | null, nowMs: number): boolean;
  oauthStateCookie(value: string, maxAge: number): string;
  exchangeCodeForToken(code: string): Promise<string | null>;
  getGitHubUser(token: string): Promise<{ login: string; avatar_url: string } | null>;
  checkRepoPermission(token: string, username: string): Promise<string | null>;
  createSession(input: {
    githubUser: string;
    accessToken: string;
    avatarUrl: string;
    isAdmin: boolean;
    role: string;
  }): string;
  resolveUserRole(username: string, permission: string): string;
  sessionCookie(sessionId: string): string;
  accessDeniedHTML(repo: string): string;
  loginPageHTML(errorMsg?: string): string;
  inlinePageHeaders(): Record<string, string>;
}

async function fetchGitHubAvatar(username: string, pat: string): Promise<string> {
  try {
    const resp = await fetch(`https://api.github.com/users/${username}`, {
      headers: {
        Authorization: `Bearer ${pat}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "Shipwright-Fleet-Command",
      },
    });
    if (!resp.ok) return "";
    const data = (await resp.json()) as { avatar_url?: string };
    return data.avatar_url || "";
  } catch {
    return "";
  }
}

function redirectWithSession(sessionId: string, deps: GitHubAuthDeps): Response {
  return new Response(null, {
    status: 302,
    headers: { Location: "/", "Set-Cookie": deps.sessionCookie(sessionId) },
  });
}

export async function handleGitHubAuthCallback(
  url: URL,
  req: Request,
  deps: GitHubAuthDeps,
): Promise<Response> {
  if (!deps.consumeOauthState(req.headers.get("cookie"), url.searchParams.get("state"), Date.now())) {
    return new Response("Invalid or expired OAuth state; start sign-in again", {
      status: 400,
      headers: { "Set-Cookie": deps.oauthStateCookie("", 0) },
    });
  }
  const code = url.searchParams.get("code");
  if (!code) return new Response("Missing code parameter", { status: 400 });
  const accessToken = await deps.exchangeCodeForToken(code);
  if (!accessToken) return new Response("Failed to exchange code for token", { status: 500 });
  const user = await deps.getGitHubUser(accessToken);
  if (!user) return new Response("Failed to get user info", { status: 500 });
  const permission = await deps.checkRepoPermission(accessToken, user.login);
  const isAdmin = !!permission && deps.allowedPermissions.includes(permission);
  if (!isAdmin) {
    return new Response(deps.accessDeniedHTML(deps.dashboardRepo), {
      status: 403,
      headers: deps.inlinePageHeaders(),
    });
  }
  const sessionId = deps.createSession({
    githubUser: user.login,
    accessToken,
    avatarUrl: user.avatar_url,
    isAdmin,
    role: deps.resolveUserRole(user.login, permission),
  });
  return redirectWithSession(sessionId, deps);
}

export async function handleGitHubPatLogin(
  req: Request,
  deps: GitHubAuthDeps,
): Promise<Response> {
  const formData = await req.formData();
  const username = ((formData.get("username") as string) || "").trim();
  if (!username) {
    return new Response(deps.loginPageHTML("Please enter a GitHub username"), {
      status: 400,
      headers: deps.inlinePageHeaders(),
    });
  }
  const permission = await deps.checkRepoPermission(deps.githubPat, username);
  const isAdmin = !!permission && deps.allowedPermissions.includes(permission);
  if (!isAdmin) {
    return new Response(deps.accessDeniedHTML(deps.dashboardRepo), {
      status: 403,
      headers: deps.inlinePageHeaders(),
    });
  }
  const avatarUrl = await fetchGitHubAvatar(username, deps.githubPat);
  const sessionId = deps.createSession({
    githubUser: username,
    accessToken: "",
    avatarUrl,
    isAdmin,
    role: deps.resolveUserRole(username, permission),
  });
  return redirectWithSession(sessionId, deps);
}

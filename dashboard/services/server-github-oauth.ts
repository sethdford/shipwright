/** GitHub OAuth API calls and login/logout helpers for dashboard/server.ts. */
import type { AuthMode } from "../types/server.js";
import { OAUTH_STATE_COOKIE, OAuthStateStore, oauthStateFromCookie } from "./auth-flow.js";
import { renderAccessDeniedHTML, renderLoginPageHTML, renderLogoutConfirmHTML } from "./auth-pages.js";
import { type GuardConfig, sessionCookieAttributes } from "./request-guard.js";
import { inlinePageHeaders } from "./security-headers.js";
import type { SessionStore } from "./server-sessions.js";

async function exchangeGithubCode(
  clientId: string,
  clientSecret: string,
  code: string,
): Promise<string | null> {
  try {
    const resp = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
    });
    const data = (await resp.json()) as { access_token?: string };
    return data.access_token || null;
  } catch {
    return null;
  }
}

async function fetchGithubUser(token: string): Promise<{ login: string; avatar_url: string } | null> {
  try {
    const resp = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "Shipwright-Fleet-Command",
      },
    });
    if (!resp.ok) return null;
    return (await resp.json()) as { login: string; avatar_url: string };
  } catch {
    return null;
  }
}

async function fetchRepoPermission(
  dashboardRepo: string,
  token: string,
  username: string,
): Promise<string | null> {
  if (!dashboardRepo) return null;
  const [owner, repo] = dashboardRepo.split("/");
  if (!owner || !repo) return null;
  try {
    const resp = await fetch(
      `https://api.github.com/repos/${owner}/${repo}/collaborators/${username}/permission`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "Shipwright-Fleet-Command",
        },
      },
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as { permission?: string };
    return data.permission || null;
  } catch {
    return null;
  }
}

export interface GitHubOAuthOptions {
  clientId: string;
  clientSecret: string;
  dashboardRepo: string;
  githubPat: string;
  allowedPermissions: string[];
  guard: GuardConfig;
  authMode: AuthMode;
  sessionStore: SessionStore;
}

export interface GitHubOAuthRouteDeps {
  dashboardRepo: string;
  githubPat: string;
  allowedPermissions: string[];
  consumeOauthState: (cookie: string | null, state: string, nowMs: number) => boolean;
  oauthStateCookie: (value: string, maxAge: number) => string;
  exchangeCodeForToken: (code: string) => Promise<string | null>;
  getGitHubUser: (token: string) => Promise<{ login: string; avatar_url: string } | null>;
  checkRepoPermission: (token: string, username: string) => Promise<string | null>;
  createSession: (input: {
    githubUser: string;
    accessToken: string;
    avatarUrl: string;
    isAdmin: boolean;
    role: string;
  }) => string;
  resolveUserRole: (username: string, repoPermission: string | null) => "viewer" | "operator" | "admin";
  sessionCookie: (sessionId: string) => string;
  accessDeniedHTML: (repo: string) => string;
  loginPageHTML: (error?: string) => string;
  inlinePageHeaders: () => Record<string, string>;
}

export interface GitHubOAuthService {
  readonly authMode: AuthMode;
  readonly isAuthEnabled: boolean;
  loginPageHTML(error?: string): string;
  logoutConfirmHTML(): string;
  handleAuthGitHub(): Response;
  handleAuthLogout(req: Request): Response;
  buildRouteDeps(): GitHubOAuthRouteDeps;
}

function buildRouteDeps(
  opts: GitHubOAuthOptions,
  oauthStates: OAuthStateStore,
  stateCookie: (value: string, maxAge: number) => string,
  loginPageHTML: (error?: string) => string,
): GitHubOAuthRouteDeps {
  return {
    dashboardRepo: opts.dashboardRepo,
    githubPat: opts.githubPat,
    allowedPermissions: opts.allowedPermissions,
    consumeOauthState: (cookie, state, nowMs) => oauthStates.consume(oauthStateFromCookie(cookie), state, nowMs),
    oauthStateCookie: stateCookie,
    exchangeCodeForToken: (code) => exchangeGithubCode(opts.clientId, opts.clientSecret, code),
    getGitHubUser: fetchGithubUser,
    checkRepoPermission: (token, username) => fetchRepoPermission(opts.dashboardRepo, token, username),
    createSession: (input) =>
      opts.sessionStore.createSession(input as Parameters<SessionStore["createSession"]>[0]),
    resolveUserRole: opts.sessionStore.resolveUserRole,
    sessionCookie: opts.sessionStore.sessionCookie,
    accessDeniedHTML: renderAccessDeniedHTML,
    loginPageHTML,
    inlinePageHeaders,
  };
}

export function createGitHubOAuth(opts: GitHubOAuthOptions): GitHubOAuthService {
  const oauthStates = new OAuthStateStore();
  const stateCookie = (value: string, maxAge: number) =>
    `${OAUTH_STATE_COOKIE}=${value}; ${sessionCookieAttributes(opts.guard).replace("Path=/", "Path=/auth")}; Max-Age=${maxAge}`;
  const loginPageHTML = (error?: string) => renderLoginPageHTML(opts.authMode, error);

  return {
    authMode: opts.authMode,
    isAuthEnabled: opts.authMode !== "none",
    loginPageHTML,
    logoutConfirmHTML: () => renderLogoutConfirmHTML(),
    handleAuthGitHub: () => {
      const state = oauthStates.issue(Date.now());
      const params = new URLSearchParams({ client_id: opts.clientId, state, scope: "read:org repo" });
      return new Response(null, {
        status: 302,
        headers: {
          Location: `https://github.com/login/oauth/authorize?${params.toString()}`,
          "Set-Cookie": stateCookie(state, 600),
        },
      });
    },
    handleAuthLogout: (req) => {
      opts.sessionStore.deleteSessionByCookie(req.headers.get("cookie"));
      return new Response(null, {
        status: 302,
        headers: { Location: "/login", "Set-Cookie": opts.sessionStore.clearSessionCookie() },
      });
    },
    buildRouteDeps: () => buildRouteDeps(opts, oauthStates, stateCookie, loginPageHTML),
  };
}

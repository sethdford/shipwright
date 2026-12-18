const GITHUB_SVG =
  '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z"/></svg>';

const CARD_BASE_CSS = [
  "*,*::before,*::after{margin:0;padding:0;box-sizing:border-box}",
  "body{background:#060a14;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:'Plus Jakarta Sans',sans-serif;color:#e8ecf4}",
  ".card{max-width:400px;width:90%;background:rgba(10,22,40,0.8);border:1px solid rgba(0,212,255,0.08);border-radius:16px;padding:3rem;text-align:center}",
  ".card .icon,.card .anchor{font-size:2.5rem;margin-bottom:1rem;opacity:.7}",
  ".card h1{font-family:'Instrument Serif',serif;font-size:2rem;font-weight:400;margin-bottom:.5rem}",
  ".card p{font-size:.95rem;color:#8899b8;margin-bottom:2rem;line-height:1.5}",
].join("");

const LOGIN_EXTRA_CSS = [
  ".login-input:focus{border-color:rgba(0,212,255,0.6)!important;outline:2px solid #00d4ff;outline-offset:2px}",
  ".card h1{color:#e8ecf4}",
  ".btn-github{display:inline-flex;align-items:center;gap:.6rem;background:linear-gradient(135deg,#00d4ff,#0066ff);color:#060a14;border:none;border-radius:8px;padding:.85rem 2rem;font-family:'Plus Jakarta Sans',sans-serif;font-size:.95rem;font-weight:700;cursor:pointer;text-decoration:none;transition:opacity .2s,transform .15s;width:100%}",
  ".btn-github:hover{opacity:.9;transform:translateY(-1px)}.btn-github:active{transform:translateY(0)}",
  ".btn-github svg{width:20px;height:20px;fill:#060a14}",
].join("");

const DENIED_EXTRA_CSS = [
  ".card h1{color:#ff6b6b;margin-bottom:.75rem}",
  ".card code{background:rgba(0,212,255,0.08);padding:.15rem .5rem;border-radius:4px;font-size:.9rem;color:#00d4ff}",
  ".link{color:#00d4ff;text-decoration:none;font-weight:600;font-size:.95rem;transition:opacity .2s}.link:hover{opacity:.8}",
].join("");

function renderAuthShell(title: string, css: string, body: string): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${title}</title><style>${CARD_BASE_CSS}${css}</style></head><body><div class="card">${body}</div></body></html>`;
}

function renderPatForm(errorHtml: string): string {
  const inputStyle =
    "background:rgba(0,212,255,0.04);border:1px solid rgba(0,212,255,0.15);border-radius:8px;padding:0.85rem 1rem;color:#e8ecf4;font-family:'Plus Jakarta Sans',sans-serif;font-size:0.95rem;transition:border-color 0.2s;";
  return `${errorHtml}<form method="POST" action="/auth/pat-login" style="display:flex;flex-direction:column;gap:1rem;"><input name="username" type="text" required class="login-input" aria-label="GitHub username" placeholder="GitHub username" style="${inputStyle}" /><button type="submit" class="btn-github" style="justify-content:center;">${GITHUB_SVG}Verify &amp; Sign In</button></form>`;
}

export function renderLoginPageHTML(mode: "pat" | "oauth" | "none", error?: string): string {
  const errorHtml = error
    ? `<p style="color:#f43f5e;margin-bottom:1.5rem;font-size:0.9rem;">${error}</p>`
    : "";
  const actionBlock =
    mode === "pat"
      ? renderPatForm(errorHtml)
      : `${errorHtml}<a class="btn-github" href="/auth/github">${GITHUB_SVG}Sign in with GitHub</a>`;
  const subtitle =
    mode === "pat"
      ? "Enter your GitHub username to verify access"
      : "Sign in to access the dashboard";
  return renderAuthShell(
    "Fleet Command \u2014 Sign In",
    LOGIN_EXTRA_CSS,
    `<div class="anchor">\u2693</div><h1>Fleet Command</h1><p>${subtitle}</p>${actionBlock}`,
  );
}

export function renderAccessDeniedHTML(repo: string): string {
  return renderAuthShell(
    "Fleet Command — Access Denied",
    DENIED_EXTRA_CSS,
    `<div class="icon">\u26D4</div><h1>Access Denied</h1><p>You need admin or write access to <code>${repo}</code> to view this dashboard.</p><a class="link" href="/auth/logout">Sign in with a different account</a>`,
  );
}

export function renderLogoutConfirmHTML(): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign out — Shipwright</title><style>body{font-family:system-ui,sans-serif;background:#0b1020;color:#e6e8ef;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}form{display:flex;flex-direction:column;gap:1rem;align-items:center}button{font:inherit;padding:.6rem 1.4rem;border-radius:6px;border:0;background:#3b82f6;color:#fff;cursor:pointer}a{color:#93c5fd}</style></head><body><form method="POST" action="/auth/logout"><p>Sign out of Shipwright?</p><button type="submit" autofocus>Sign out</button><a href="/">Cancel</a></form></body></html>`;
}

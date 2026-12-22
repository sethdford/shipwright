import type { WorkspaceStore } from "../../../shared/kernel/ports";

export interface AuthIO {
  out(line: string): void;
  err(line: string): void;
}

interface StoredUser {
  login: string;
  token: string;
  user?: { login?: string; name?: string; email?: string; avatar_url?: string };
  stored_at?: string;
}

interface AuthStoreData {
  users: StoredUser[];
  active_user: string | null;
}

const HELP_TEXT = [
  "shipwright auth — GitHub accounts and multi-user authentication",
  "",
  "Usage: shipwright auth <command> [args]",
  "",
  "Commands:",
  "  login              Add the account that the GitHub CLI (gh) is signed in to",
  "  logout [user]      Remove stored credentials for a user",
  "  status             Show current authentication status",
  "  users              List all authenticated users",
  "  switch <user>      Switch active authenticated user",
  "  token [user]       Print token for active or named user",
  "  user [user]        Show profile metadata for active or named user",
  "  help               Show this help message",
].join("\n");

async function loadAuthStore(ws: WorkspaceStore): Promise<AuthStoreData> {
  const file = `${ws.home}/.shipwright/auth.json`;
  const raw = await ws.readText(file);
  if (!raw) {
    const init: AuthStoreData = { users: [], active_user: null };
    await ws.writeText(file, `${JSON.stringify(init, null, 2)}\n`, 0o600);
    return init;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<AuthStoreData>;
    return {
      users: Array.isArray(parsed.users) ? parsed.users : [],
      active_user: typeof parsed.active_user === "string" ? parsed.active_user : null,
    };
  } catch {
    return { users: [], active_user: null };
  }
}

async function saveAuthStore(ws: WorkspaceStore, data: AuthStoreData): Promise<void> {
  await ws.writeText(
    `${ws.home}/.shipwright/auth.json`,
    `${JSON.stringify(data, null, 2)}\n`,
    0o600,
  );
}

function findUser(store: AuthStoreData, login?: string): StoredUser | undefined {
  const target = login || store.active_user || "";
  return store.users.find((u) => u.login === target);
}

async function handleStatusOrUsers(cmd: string, store: AuthStoreData, io: AuthIO): Promise<number> {
  if (cmd === "status") {
    const active = findUser(store);
    if (!active) {
      io.out("Not logged in. Run 'shipwright auth login' to authenticate.");
      return 0;
    }
    io.out(`Logged in as ${active.login} (${active.user?.name || active.login})`);
    return 0;
  }
  if (store.users.length === 0) {
    io.out("No users authenticated. Run 'shipwright auth login'.");
    return 0;
  }
  for (const u of store.users) {
    const mark = u.login === store.active_user ? "*" : " ";
    io.out(`${mark} ${u.login} (${u.user?.email || "no email"})`);
  }
  return 0;
}

async function handleMutation(
  cmd: string,
  target: string | undefined,
  store: AuthStoreData,
  ws: WorkspaceStore,
  io: AuthIO,
): Promise<number> {
  if (cmd === "switch") {
    if (!target) {
      io.err("Usage: shipwright auth switch <username>");
      return 1;
    }
    if (!store.users.some((u) => u.login === target)) {
      io.err(`User not found: ${target}`);
      return 1;
    }
    store.active_user = target;
    await saveAuthStore(ws, store);
    io.out(`Switched active user to ${target}`);
    return 0;
  }
  const who = target || store.active_user || "";
  if (!who || !store.users.some((u) => u.login === who)) {
    io.err(`User not found: ${who || "(none)"}`);
    return 1;
  }
  store.users = store.users.filter((u) => u.login !== who);
  store.active_user = store.users[0]?.login ?? null;
  await saveAuthStore(ws, store);
  io.out(`User removed: ${who}`);
  return 0;
}

/** The profile that `gh api user` printed, or null when it is not one. */
function parseProfile(raw: string): (NonNullable<StoredUser["user"]> & { login: string }) | null {
  try {
    const told = JSON.parse(raw) as Record<string, unknown> | null;
    if (typeof told?.login !== "string" || !told.login) return null;
    const text = (key: string) => {
      const value = told[key];
      return typeof value === "string" ? { [key]: value } : {};
    };
    return { login: told.login, ...text("name"), ...text("email"), ...text("avatar_url") };
  } catch {
    return null;
  }
}

async function handleLogin(store: AuthStoreData, ws: WorkspaceStore, io: AuthIO): Promise<number> {
  const token = await ws.run(["gh", "auth", "token"], { timeoutMs: 10_000 });
  if (token.exitCode !== 0 || !token.stdout.trim()) {
    io.err("The GitHub CLI is not signed in. Run 'gh auth login', then 'shipwright auth login'.");
    return 1;
  }
  const answer = await ws.run(["gh", "api", "user"], { timeoutMs: 30_000 });
  const user = answer.exitCode === 0 ? parseProfile(answer.stdout) : null;
  if (!user) {
    io.err("GitHub did not say whose token this is, so nobody was signed in.");
    return 1;
  }
  const added: StoredUser = {
    login: user.login,
    token: token.stdout.trim(),
    user,
    stored_at: new Date().toISOString(),
  };
  store.users = [...store.users.filter((u) => u.login !== user.login), added];
  store.active_user = user.login;
  await saveAuthStore(ws, store);
  io.out(`Logged in as ${user.login}`);
  return 0;
}

export async function runAuth(
  args: readonly string[],
  ws: WorkspaceStore,
  io: AuthIO,
): Promise<number> {
  const cmd = args[0] ?? "help";
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  const store = await loadAuthStore(ws);
  if (cmd === "status" || cmd === "users") return handleStatusOrUsers(cmd, store, io);
  if (cmd === "switch" || cmd === "logout") return handleMutation(cmd, args[1], store, ws, io);
  if (cmd === "token" || cmd === "user") {
    const u = findUser(store, args[1]);
    if (!u) {
      io.err("No user logged in.");
      return 1;
    }
    io.out(cmd === "token" ? u.token : JSON.stringify(u.user ?? { login: u.login }, null, 2));
    return 0;
  }
  if (cmd === "login") {
    return handleLogin(store, ws, io);
  }
  io.err(`Unknown command: ${cmd}`);
  return 1;
}

/**
 * Port of `scripts/sw-setup.sh` (F2 — uses WorkspaceStore port only).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import type { PlatformIO } from "./platform-io";

const REQUIRED_TOOLS = ["tmux", "bash", "git", "jq", "gh", "claude"] as const;

const HELP_TEXT = [
  "Shipwright Setup — Interactive 4-phase onboarding wizard",
  "",
  "Usage:",
  "  shipwright setup [--skip-daemon-prompt]",
  "",
  "Phases:",
  "  Phase 1: Prerequisites check (tmux, bash, git, jq, gh, claude, bun)",
  "  Phase 2: Repo analysis (language, test framework, CI detection)",
  "  Phase 3: Workspace (~/.shipwright)",
  "  Phase 4: Result (run shipwright doctor for a full check)",
  "",
  "Options:",
  "  --skip-daemon-prompt   Skip interactive daemon start prompt",
  "  -h, --help             Show this help message",
].join("\n");

async function detectOs(ws: WorkspaceStore): Promise<"macOS" | "Linux" | "Unknown"> {
  const r = await ws.run(["uname", "-s"], { timeoutMs: 2_000 });
  const raw = r.stdout.trim();
  if (raw === "Darwin") return "macOS";
  if (raw === "Linux") return "Linux";
  return "Unknown";
}

async function detectLanguages(ws: WorkspaceStore, root: string): Promise<string[]> {
  const found: string[] = [];
  if (await ws.exists(`${root}/package.json`)) found.push("Node.js/TypeScript");
  if (await ws.exists(`${root}/Cargo.toml`)) found.push("Rust");
  if (await ws.exists(`${root}/go.mod`)) found.push("Go");
  if (await ws.exists(`${root}/pyproject.toml`)) found.push("Python");
  return found.length > 0 ? found : ["Generic"];
}

async function findMissingTools(ws: WorkspaceStore): Promise<string[]> {
  const missing: string[] = [];
  for (const tool of REQUIRED_TOOLS) {
    const r = await ws.run(["which", tool], { timeoutMs: 2_000 });
    if (r.exitCode !== 0) missing.push(tool);
  }
  return missing;
}

export async function runSetup(
  args: readonly string[],
  ws: WorkspaceStore,
  io: PlatformIO,
): Promise<number> {
  if (args.includes("--help") || args.includes("-h") || args[0] === "help") {
    io.out(HELP_TEXT);
    return 0;
  }
  const skipDaemonPrompt = args.includes("--skip-daemon-prompt");
  const os = await detectOs(ws);
  io.out(`PHASE 1: PREREQUISITES (${os})`);
  const missing = await findMissingTools(ws);
  io.out(
    missing.length === 0
      ? "  ✓ All required tools available"
      : `  ⚠ Missing: ${missing.join(", ")}`,
  );

  io.out("PHASE 2: REPO ANALYSIS");
  const rootRes = await ws.run(["git", "rev-parse", "--show-toplevel"], { timeoutMs: 3_000 });
  const root = rootRes.exitCode === 0 && rootRes.stdout.trim() ? rootRes.stdout.trim() : ws.cwd;
  const langs = await detectLanguages(ws, root);
  io.out(`  Repo: ${root} (${langs.join(", ")})`);

  io.out("PHASE 3: WORKSPACE");
  await ws.run(["mkdir", "-p", `${ws.home}/.shipwright`], { timeoutMs: 2_000 });
  io.out(`  ✓ Workspace ready (${skipDaemonPrompt ? "daemon prompt skipped" : "ready"})`);

  io.out("PHASE 4: RESULT");
  if (missing.length > 0) {
    io.err(`  ✗ Setup is not complete: install ${missing.join(", ")} and run it again.`);
    return 1;
  }
  io.out("  ✓ Setup complete — run `shipwright doctor` to verify environment.");
  return 0;
}

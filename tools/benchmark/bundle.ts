/**
 * Packs the Shipwright of this checkout's last commit, with Bun, git and Claude Code, into one archive
 * that `contestants.py` unpacks in each task's container. It needs Docker, to build git.
 *
 *   bun tools/benchmark/bundle.ts <file.tar.gz>
 */
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
/** The parts of the npm package that a pipeline reads. */
const PARTS = [
  ...["package.json", "bun.lock", "bunfig.toml", "config", "scripts", "src", "schemas"],
  ...["templates", "claude-code", ".claude/agents", ".claude/hooks"],
];

/** One mirror that did not answer cost a try of the second pilot. */
const GIT_MIRRORS = [
  "https://mirrors.edge.kernel.org",
  "https://cdn.kernel.org",
  "https://www.kernel.org",
];

function buildGit(into: string): void {
  const file = ["-f", join(import.meta.dir, "git.Dockerfile")];
  const output = ["--output", `type=local,dest=${into}`, import.meta.dir];
  const built = GIT_MIRRORS.some((mirror) => {
    const args = ["build", "-q", ...file, "--build-arg", `MIRROR=${mirror}`, ...output];
    return spawnSync("docker", args, { stdio: "inherit" }).status === 0;
  });
  if (!built) throw new Error("docker could not build git from any mirror");
}

const out = process.argv[2];
const claude = Bun.which(process.env.CLAUDE_BIN ?? "claude");
if (!out || !claude) {
  console.error("Usage: bun tools/benchmark/bundle.ts <file.tar.gz>   (needs claude in the PATH)");
  process.exit(2);
}

const stage = mkdtempSync(join(tmpdir(), "sw-bench-bundle-"));
try {
  const app = join(stage, "shipwright");
  mkdirSync(app);
  mkdirSync(join(stage, "bin"));
  const tar = execFileSync("git", ["archive", "HEAD", "--", ...PARTS], {
    cwd: ROOT,
    maxBuffer: 1 << 28,
  });
  execFileSync("tar", ["-x", "-C", app], { input: tar });
  const install = ["install", "--production", "--frozen-lockfile", "--ignore-scripts"];
  execFileSync(process.execPath, install, { cwd: app, stdio: "inherit" });
  // The pipeline starts the `claude` below; the copy inside the SDK's package is 300 MB more.
  const sdkBinary = join(app, "node_modules/@anthropic-ai/claude-agent-sdk-linux-x64");
  rmSync(sdkBinary, { recursive: true, force: true });
  copyFileSync(realpathSync(process.execPath), join(stage, "bin/bun"));
  copyFileSync(realpathSync(claude), join(stage, "bin/claude"));
  execFileSync("chmod", ["755", join(stage, "bin/bun"), join(stage, "bin/claude")]);
  buildGit(stage);
  execFileSync("tar", ["-czf", resolve(out), "-C", stage, "shipwright", "bin", "git"]);
} finally {
  rmSync(stage, { recursive: true, force: true });
}

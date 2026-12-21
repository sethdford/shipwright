import { existsSync } from "node:fs";
import { join } from "node:path";
import { BunProcessRunner } from "../process/bun-process-runner";

const REPO_ROOT = join(import.meta.dir, "..", "..", "..");

/** Ensures a zero-crate native Rust TCB binary is built on fresh clones / CI. */
export async function ensureNativeCrateBinary(
  crateName: "dual-kernel-rs" | "binary-verifier-rs" | "sandbox-rs" | "tcb-kernel-rs",
): Promise<string> {
  const bin = join(REPO_ROOT, "native", crateName, "target", "release", crateName);
  if (existsSync(bin)) return bin;
  const manifest = join(REPO_ROOT, "native", crateName, "Cargo.toml");
  const runner = new BunProcessRunner();
  const build = await runner.run({
    argv: ["cargo", "build", "--release", "--manifest-path", manifest],
    timeoutMs: 90_000,
  });
  if (build.exitCode !== 0) {
    throw new Error(`cargo build failed for ${crateName}: ${build.stderr.trim()}`);
  }
  return bin;
}

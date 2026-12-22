import type { ProcessRunner } from "../shared/kernel/ports";

/** rustup finds its toolchain through HOME. A test that replaces HOME needs this, or cargo can't run. */
export async function rustupEnv(runner: ProcessRunner): Promise<readonly string[]> {
  const res = await runner
    .run({ argv: ["rustup", "show", "home"], timeoutMs: 5_000 })
    .catch(() => null);
  return res?.exitCode === 0 ? [`RUSTUP_HOME=${res.stdout.trim()}`] : [];
}

/**
 * F2 helper resolving and compiling Shipwright's zero-crate native Rust TCB binaries.
 * Works inside a repo clone, from any external working directory (`ws.packageRoot`),
 * and under read-only global npm installs (compiling into `~/.shipwright/native-target`).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";

export type NativeBinaryResult =
  | { readonly ok: true; readonly binaryPath: string }
  | { readonly ok: false; readonly binaryPath: string; readonly error: string };

async function isExecutable(ws: WorkspaceStore, path: string): Promise<boolean> {
  const probe = await ws
    .run(["test", "-x", path], { timeoutMs: 5_000 })
    .catch(() => ({ exitCode: 1, stdout: "", stderr: "", timedOut: false }));
  return probe.exitCode === 0;
}

async function isLinuxHost(ws: WorkspaceStore): Promise<boolean> {
  const r = await ws
    .run(["uname", "-s"], { timeoutMs: 5_000 })
    .catch(() => ({ exitCode: 1, stdout: "", stderr: "", timedOut: false }));
  return r.exitCode === 0 && r.stdout.trim() === "Linux";
}

export async function resolveNativeCrateBinary(
  ws: WorkspaceStore,
  crateName: string,
): Promise<NativeBinaryResult> {
  const root = ws.packageRoot ?? ws.cwd;
  const prebuilt = `${root}/native/${crateName}/target/release/${crateName}`;
  if (await isExecutable(ws, prebuilt)) return { ok: true, binaryPath: prebuilt };

  const targetDir = ws.home
    ? `${ws.home}/.shipwright/native-target/${crateName}`
    : `${root}/native/${crateName}/target`;
  const cached = `${targetDir}/release/${crateName}`;
  if (ws.home && (await isExecutable(ws, cached))) return { ok: true, binaryPath: cached };

  const manifest = `${root}/native/${crateName}/Cargo.toml`;
  const baseArgs = [
    "cargo",
    "build",
    "--release",
    "--manifest-path",
    manifest,
    "--target-dir",
    targetDir,
  ];
  const argv = (await isLinuxHost(ws))
    ? ["env", "RUSTFLAGS=-C relocation-model=pic -C link-arg=-Wl,-z,relro,-z,now", ...baseArgs]
    : baseArgs;
  const build = await ws
    .run(argv, { timeoutMs: 90_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "cargo unavailable", timedOut: false }));
  if (build.exitCode !== 0) {
    return {
      ok: false,
      binaryPath: cached,
      error: `${crateName} build failed: ${build.stderr.trim() || "cargo unavailable"}`,
    };
  }
  return { ok: true, binaryPath: cached };
}

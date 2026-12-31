/**
 * Finds Shipwright's own Rust programs (`native/`) and builds the ones that are missing or older
 * than their source. Works in a clone, from any other folder, and in a read-only global install,
 * where the build goes to `~/.shipwright/native-target`.
 */
import type { WorkspaceStore } from "./ports";

type Host = Pick<WorkspaceStore, "run" | "home" | "cwd" | "packageRoot">;

export type NativeBinaryResult =
  | { readonly ok: true; readonly binaryPath: string }
  | { readonly ok: false; readonly binaryPath: string; readonly error: string };

/** How long the first build of one of those programs may take on a slow or busy computer. */
export const NATIVE_BUILD_MS = 90_000;

const HARDENED = "RUSTFLAGS=-C relocation-model=pic -C link-arg=-Wl,-z,relro,-z,now";

const isExecutable = (ws: Host, path: string): Promise<boolean> =>
  ws.run(["test", "-x", path], { timeoutMs: 5_000 }).then(
    ({ exitCode }) => exitCode === 0,
    () => false,
  );

const hasNewerSource = (ws: Host, folder: string, built: string): Promise<boolean> =>
  ws.run(["find", `${folder}/src`, "-name", "*.rs", "-newer", built], { timeoutMs: 5_000 }).then(
    ({ exitCode, stdout }) => exitCode === 0 && stdout.trim() !== "",
    () => false,
  );

export const isLinuxHost = (ws: Host): Promise<boolean> =>
  ws.run(["uname", "-s"], { timeoutMs: 5_000 }).then(
    ({ exitCode, stdout }) => exitCode === 0 && stdout.trim() === "Linux",
    () => false,
  );

export async function resolveNativeBinary(ws: Host, crate: string): Promise<NativeBinaryResult> {
  const folder = `${ws.packageRoot ?? ws.cwd}/native/${crate}`;
  const targetDir = ws.home ? `${ws.home}/.shipwright/native-target/${crate}` : `${folder}/target`;
  const binaryPath = `${targetDir}/release/${crate}`;
  for (const built of new Set([`${folder}/target/release/${crate}`, binaryPath])) {
    if (!(await isExecutable(ws, built))) continue;
    if (!(await hasNewerSource(ws, folder, built))) return { ok: true, binaryPath: built };
  }
  const manifest = ["--manifest-path", `${folder}/Cargo.toml`, "--target-dir", targetDir];
  const cargo = ["cargo", "build", "--release", ...manifest];
  const argv = (await isLinuxHost(ws)) ? ["env", HARDENED, ...cargo] : cargo;
  const build = await ws.run(argv, { timeoutMs: NATIVE_BUILD_MS }).catch(() => null);
  if (build?.exitCode === 0) return { ok: true, binaryPath };
  const why = build?.stderr.trim() || "cargo unavailable";
  return { ok: false, binaryPath, error: `${crate} build failed: ${why}` };
}

export interface NativeRun {
  readonly binaryPath: string;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs one of those programs. Exit code 127 means that it could not be built or started. */
export async function runNative(
  ws: Host,
  crate: string,
  args: readonly string[],
  timeoutMs = 15_000,
): Promise<NativeRun> {
  const found = await resolveNativeBinary(ws, crate);
  const { binaryPath } = found;
  if (!found.ok) return { binaryPath, exitCode: 127, stdout: "", stderr: found.error };
  const run = await ws.run([binaryPath, ...args], { timeoutMs }).catch(() => null);
  if (!run) return { binaryPath, exitCode: 127, stdout: "", stderr: "exec failed" };
  return { binaryPath, exitCode: run.exitCode, stdout: run.stdout, stderr: run.stderr };
}

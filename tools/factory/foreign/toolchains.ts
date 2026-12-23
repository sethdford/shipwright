import { existsSync, renameSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";

function ask(...argv: string[]): string | null {
  if (!Bun.which(argv[0] ?? "")) return null;
  const r = Bun.spawnSync(argv);
  return r.exitCode === 0 ? r.stdout.toString().trim() : null;
}

/** For the tools of a world: no other Go version is fetched, and its module folder can be removed. */
export const TOOL_ENV = { GOTOOLCHAIN: "local", GOFLAGS: "-modcacherw" };

/** The agent's sandbox hides the home folder of whoever runs this, so a compiler there is copied out. */
function outsideHome(root: string): string {
  if (!root.startsWith(`${homedir()}/`)) return root;
  const copy = join(tmpdir(), `sw-foreign-toolchain-${basename(root)}`);
  if (existsSync(copy)) return copy;
  const partial = `${copy}.${process.pid}`;
  const r = Bun.spawnSync(["cp", "-a", root, partial]);
  if (r.exitCode !== 0) throw new Error(`could not copy ${root}: ${r.stderr}`);
  renameSync(partial, copy);
  return copy;
}

/**
 * Puts the real compilers of this machine first in the PATH. `cargo` and `go` from a version
 * manager look for their toolchain in the home folder, and every world has an empty one.
 */
export function useRealToolchains(): void {
  const roots = [ask("rustc", "--print", "sysroot"), ask("go", "env", "GOROOT")];
  const dirs = roots.flatMap((d) => (d ? [join(outsideHome(d), "bin")] : []));
  process.env.PATH = [...dirs, process.env.PATH].join(delimiter);
}

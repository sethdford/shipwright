import { lstat, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** Scripts and path files are small; a program that somebody put into `bin` is not text to rewrite. */
const MAX_BYTES = 1_000_000;
const INSTALLED = /\.pth$|^__editable__.*\.py$|^_editable.*\.py$/;

async function namesIn(dir: string): Promise<readonly string[]> {
  return readdir(dir).catch(() => []);
}

async function rewrite(path: string, from: string, to: string): Promise<void> {
  const info = await lstat(path).catch(() => null);
  if (!info?.isFile() || info.size > MAX_BYTES) return;
  const bytes = await readFile(path);
  if (bytes.includes(0) || !bytes.includes(from)) return;
  // `/a/repo` must not match inside `/a/repo-2`.
  const at = new RegExp(`${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w.-])`, "g");
  await writeFile(
    path,
    bytes.toString("utf8").replace(at, () => to),
  );
}

/** The files of a virtual environment that hold the folder it was made for. */
async function filesOf(venv: string): Promise<readonly string[]> {
  const files = (await namesIn(join(venv, "bin"))).map((name) => join(venv, "bin", name));
  files.push(join(venv, "pyvenv.cfg"));
  for (const python of await namesIn(join(venv, "lib"))) {
    const packages = join(venv, "lib", python, "site-packages");
    for (const name of await namesIn(packages)) {
      if (INSTALLED.test(name)) files.push(join(packages, name));
      if (name.endsWith(".dist-info")) files.push(join(packages, name, "direct_url.json"));
    }
  }
  return files;
}

/**
 * Python writes the folder of a virtual environment into its scripts, and the folder of a project that is
 * installed as editable into a path file. A copy from the cache would start the Python, and test the code, of the
 * checkout that it was built in. This makes the copy in `venv` belong to its own checkout.
 */
export async function relocateVenv(venv: string): Promise<void> {
  const activate = await readFile(join(venv, "bin", "activate"), "utf8").catch(() => "");
  // The script has other lines with this name, for Windows shells; ours is the one with a plain path.
  const values = activate.split("\n").filter((l) => /^\s*(?:export )?VIRTUAL_ENV=/.test(l));
  const made = values
    .map((l) =>
      l
        .slice(l.indexOf("=") + 1)
        .replace(/["']/g, "")
        .trim(),
    )
    .find((path) => path.startsWith("/"));
  if (!made || made === venv || dirname(made) === "/") return;
  for (const path of await filesOf(venv)) await rewrite(path, dirname(made), dirname(venv));
}

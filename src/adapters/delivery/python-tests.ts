/** How to test a Python project in a copy of its checkout. */
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { byCodeUnit } from "../../shared/kernel/order";

const listed = (dir: string): readonly string[] => (existsSync(dir) ? readdirSync(dir) : []);

/** The folders that one file in `site-packages` adds: a `.pth` list, or a table that setuptools wrote. */
function foldersIn(file: string): readonly string[] {
  if (file.endsWith(".pth")) return readFileSync(file, "utf8").split("\n");
  if (!/__editable__.*\.py$/.test(file)) return [];
  const table = /^MAPPING\b.*$/m.exec(readFileSync(file, "utf8"))?.[0] ?? "";
  return [...table.matchAll(/: '([^']+)'/g)].map((m) => dirname(m[1] ?? ""));
}

/**
 * The project's own packages that are installed "editable", relative to the checkout. Such an install
 * points at the folder where it was made, so in a copy the tests would run the unchanged code.
 */
export function editableFolders(cwd: string, sites: readonly string[]): readonly string[] {
  const root = `${realpathSync(cwd)}/`;
  const found = sites.flatMap((site) =>
    listed(site).flatMap((name) => foldersIn(join(site, name))),
  );
  const own = found.map((f) => `${f.trim()}/`).filter((f) => f.startsWith(root));
  const paths = own.map((f) => relative(root, f) || ".").filter((p) => !/[^\w./-]/.test(p));
  return [...new Set(paths)].sort(byCodeUnit);
}

/**
 * A project with its own `.venv` is tested with that. Its packages point to the checkout where they
 * were installed, and a copy of the checkout must test its own code: PYTHONPATH comes before them.
 * `sites` is where the Python in the PATH keeps its packages, for a project without a `.venv`.
 */
export function pytestCmd(cwd: string, sites: readonly string[]): string {
  if (!existsSync(join(cwd, ".venv", "bin", "python"))) {
    const own = editableFolders(cwd, sites);
    return own.length > 0 ? `env PYTHONPATH=${own.join(":")} pytest` : "pytest";
  }
  const lib = join(cwd, ".venv", "lib");
  const venv = listed(lib).map((python) => join(lib, python, "site-packages"));
  const usual = existsSync(join(cwd, "src")) ? "src" : ".";
  const path = [...new Set([usual, ...editableFolders(cwd, venv)])].join(":");
  return `env PYTHONPATH=${path} .venv/bin/python -m pytest`;
}

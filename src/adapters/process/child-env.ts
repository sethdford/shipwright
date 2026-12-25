import { accessSync, constants } from "node:fs";
import { join } from "node:path";

type Env = Readonly<Record<string, string | undefined>>;

/** The environment for a child process: the variables that have a value. */
export const childEnv = (env: Env): Record<string, string> =>
  Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );

export function isExecutable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Where a program is, as a shell would find it, or null. */
export function findInPath(name: string, pathEnv: string | undefined): string | null {
  const folders = (pathEnv ?? "").split(":").filter(Boolean);
  return folders.map((folder) => join(folder, name)).find(isExecutable) ?? null;
}

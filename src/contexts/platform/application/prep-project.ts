import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { MANIFESTS, projectFiles } from "../domain/project-claims";
import type { ProjectFiles } from "../domain/project-commands";

export interface PrepIO {
  out(line: string): void;
  err(line: string): void;
}

/** What the project's root folder says about its commands. */
export async function readProject(root: string, ws: WorkspaceStore): Promise<ProjectFiles> {
  const names = await ws.listDir(root);
  const found = MANIFESTS.filter((name) => names.includes(name));
  const texts = await Promise.all(
    found.map(async (name) => [name, await ws.readText(`${root}/${name}`)] as const),
  );
  return projectFiles(names, Object.fromEntries(texts));
}

import type { AdapterError } from "../../../shared/kernel/ports";
import { err, type Result } from "../../../shared/kernel/result";
import type { PipelinePorts } from "../pipeline-ports";

type RootPorts = Pick<PipelinePorts, "cwd" | "git">;

export async function resolveRoot(
  ports: RootPorts,
  repoOverride?: string,
): Promise<Result<string, AdapterError>> {
  const dir = repoOverride ?? ports.cwd();
  if (!(await ports.git.isGitRepo(dir))) {
    return err({ kind: "failed", message: `Not a git repository: ${dir}` });
  }
  return ports.git.repoRoot(dir);
}

/** The template a name stands for here: the repository's root, or this folder outside of one. */
export async function findPipelineTemplate(
  name: string,
  ports: RootPorts & Pick<PipelinePorts, "templates">,
): ReturnType<PipelinePorts["templates"]["find"]> {
  const root = await resolveRoot(ports);
  return ports.templates.find(name, root.ok ? root.value : ports.cwd());
}

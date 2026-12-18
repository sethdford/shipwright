import type { AdapterError } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";

/** Port for `shipwright ci` local workflow file generation, template lookup, remote URL inspection, and durable events. */
export interface CiWorkflowPort {
  readFile(path: string): Promise<Result<string, AdapterError>>;
  writeFile(path: string, content: string): Promise<Result<void, AdapterError>>;
  readTemplate(relativePath: string): Promise<Result<string, AdapterError>>;
  listWorkflowContents(dir: string): Promise<readonly string[]>;
  getRemoteUrl(repoDir: string): Promise<string | null>;
  recordEvent(type: string, data: Readonly<Record<string, unknown>>): Promise<void>;
}

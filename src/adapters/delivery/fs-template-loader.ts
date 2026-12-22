import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  type PipelineTemplate,
  type PipelineTemplateLoader,
  parseTemplateJson,
} from "../../contexts/delivery";
import { byCodeUnit } from "../../shared/kernel/order";
import type { AdapterError } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";

/**
 * Loads pipeline JSON templates from:
 * 1. `SHIPWRIGHT_TEMPLATES_DIR` (if set)
 * 2. `<projectRoot>/templates/pipelines`
 * 3. `<home>/.shipwright/pipelines`
 * 4. `<repoRoot>/templates/pipelines` (built-in Shipwright templates)
 */
export class FsPipelineTemplateLoader implements PipelineTemplateLoader {
  constructor(
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly builtinTemplatesDir: string,
  ) {}

  async find(
    name: string,
    projectRoot: string,
  ): Promise<Result<{ readonly path: string; readonly template: PipelineTemplate }, AdapterError>> {
    if (name.endsWith(".json") && existsSync(name)) {
      return this.loadFile(name);
    }
    const safeName = name.replace(/\.json$/, "");
    for (const dir of this.searchDirs(projectRoot)) {
      const candidate = join(dir, `${safeName}.json`);
      if (existsSync(candidate)) return this.loadFile(candidate);
    }
    return err({ kind: "not_found", message: `Pipeline template not found: ${name}` });
  }

  async list(projectRoot: string): Promise<Result<readonly PipelineTemplate[], AdapterError>> {
    const seen = new Set<string>();
    const results: PipelineTemplate[] = [];
    for (const dir of this.searchDirs(projectRoot)) {
      if (!existsSync(dir)) continue;
      for (const file of readdirSync(dir)
        .filter((f) => f.endsWith(".json"))
        .sort(byCodeUnit)) {
        const name = basename(file, ".json");
        if (seen.has(name)) continue;
        const loaded = this.loadFile(join(dir, file));
        if (loaded.ok) {
          seen.add(name);
          results.push(loaded.value.template);
        }
      }
    }
    return ok(results);
  }

  private searchDirs(projectRoot: string): string[] {
    const dirs: string[] = [];
    if (this.env.SHIPWRIGHT_TEMPLATES_DIR) dirs.push(this.env.SHIPWRIGHT_TEMPLATES_DIR);
    dirs.push(join(projectRoot, "templates", "pipelines"));
    if (this.env.HOME) dirs.push(join(this.env.HOME, ".shipwright", "pipelines"));
    dirs.push(this.builtinTemplatesDir);
    return dirs;
  }

  private loadFile(
    path: string,
  ): Result<{ readonly path: string; readonly template: PipelineTemplate }, AdapterError> {
    try {
      const raw = readFileSync(path, "utf8");
      const parsed = parseTemplateJson(raw);
      return parsed.ok
        ? ok({ path, template: parsed.value })
        : err({ kind: "failed", message: `${path}: ${parsed.error}` });
    } catch (cause) {
      return err({ kind: "failed", message: `read ${path}: ${String(cause)}` });
    }
  }
}

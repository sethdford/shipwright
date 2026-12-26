import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { commands } from "../../src/cli/commands";
import { CAPABILITY_ROWS } from "../../src/contexts/platform/domain/capabilities-data";
import { DEMO_HELP_TEXT } from "../../src/contexts/platform/domain/demo";

/** What the pages may say about this version. Each value is counted from the code, never typed in. */
export interface DocFacts {
  readonly version: string;
  readonly commands: string;
  readonly demoChecks: string;
  readonly mcpTools: string;
  readonly rustPrograms: string;
  readonly theorems: string;
  readonly coreTheorems: string;
  readonly stages: string;
  readonly teamTemplates: string;
  readonly pipelineTemplates: string;
  readonly capabilities: string;
  readonly lastAdr: string;
}

const jsonFiles = (dir: string): number =>
  readdirSync(dir).filter((f) => f.endsWith(".json")).length;

/** `prove lean` counts the theorems that this file audits, so the docs do too. */
function theoremCount(root: string, module: string): number {
  const audited = readFileSync(join(root, "lean/ShipwrightKernel/VerifyAll.lean"), "utf8");
  return audited.split(`#print axioms ShipwrightKernel.${module}`).length - 1;
}

function stageCount(root: string): number {
  const full = JSON.parse(readFileSync(join(root, "templates/pipelines/full.json"), "utf8")) as {
    stages: { enabled?: boolean }[];
  };
  return full.stages.filter((s) => s.enabled).length;
}

export function readFacts(root: string): DocFacts {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };
  const crates = readdirSync(join(root, "native")).filter((d) =>
    existsSync(join(root, "native", d, "Cargo.toml")),
  );
  const adrs = readdirSync(join(root, "docs/adr"))
    .filter((f) => /^\d{4}-/.test(f))
    .sort();
  return {
    version: pkg.version,
    commands: String(commands.length),
    demoChecks: String((DEMO_HELP_TEXT.match(/^ *\d+\. /gm) ?? []).length),
    mcpTools: String(new Set(CAPABILITY_ROWS.flatMap((row) => row[6] ?? [])).size),
    rustPrograms: String(crates.length),
    theorems: String(theoremCount(root, "")),
    coreTheorems: String(theoremCount(root, "CoreTheorems.")),
    stages: String(stageCount(root)),
    teamTemplates: String(jsonFiles(join(root, "tmux/templates"))),
    pipelineTemplates: String(jsonFiles(join(root, "templates/pipelines"))),
    capabilities: String(CAPABILITY_ROWS.length),
    lastAdr: (adrs.at(-1) ?? "0000").slice(0, 4),
  };
}

import type { StewardPorts } from "../../contexts/delivery";
import type { Durability } from "../../shared/kernel/durability";
import { GitLocalChange } from "../git/git-local-change";
import { BunProcessRunner } from "../process/bun-process-runner";
import { GhGithubWriter } from "./gh-github-writer";
import { GhStewardReader } from "./gh-steward-reader";

/** Adapters for the PR steward: GitHub reads, the fenced F10 writer, local diff and lease queue (ADR-0017). */
export function buildStewardPorts(
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
): StewardPorts {
  const runner = new BunProcessRunner();
  return {
    reader: new GhStewardReader(runner, env.GITHUB_ACTIONS === "true"),
    writer: new GhGithubWriter(runner, durability.sideEffects),
    change: new GitLocalChange(runner, cwd),
    queue: durability.queue,
  };
}

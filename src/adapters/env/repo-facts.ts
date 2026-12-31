import { existsSync } from "node:fs";
import { join } from "node:path";
import { failedTestNames, type RepoFactsPort } from "../../contexts/delivery";
import { deriveTemplate, renderRun } from "../../contexts/planning";
import {
  type FactPorts,
  type FactStore,
  factsNote,
  knownFacts,
  provenTest,
  type RepoFacts,
  type TestKnowledge,
} from "../../contexts/platform";
import type { Durability } from "../../shared/kernel/durability";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { GitPipelineOps } from "../delivery/git-pipeline-ops";
import { lessonRepo, screenLessonText } from "../delivery/run-lessons";
import { BunProcessRunner } from "../process/bun-process-runner";
import { appendStateEntry } from "../state/state-lease";
import { buildEnvPorts } from "./build-env-ports";

const FACTS = "platform.repo-facts";
const BEGUN = "platform.repo-facts-begun";
/** Longer than a proof may take: after that, whoever began is gone. */
const BUSY_MS = 45 * 60_000;

/** Names of tests come from the tests' own output: one that instructs its reader, or holds a secret, is dropped. */
const safeNames = (names: readonly string[]): string[] =>
  names.flatMap((name) => screenLessonText(name.replace(/\s+/g, " ")) ?? []);

export function screenFacts(facts: RepoFacts): RepoFacts {
  const commands = facts.commands.map((c) => ({
    ...c,
    failing: safeNames(c.failing),
    flaky: safeNames(c.flaky),
  }));
  return { ...facts, commands };
}

export function testKnowledge(
  runner: ProcessRunner,
  env: Readonly<Record<string, string | undefined>>,
): TestKnowledge {
  const git = new GitPipelineOps(runner, env);
  return {
    testCommand: (dir) => git.detectTestCmd(dir),
    failedTests: (output) => safeNames(failedTestNames(output)),
    oneFile: (testCmd, path, content) => {
      const template = deriveTemplate(testCmd);
      return template && { template, argv: renderRun(template, path, content) };
    },
  };
}

/** Facts in the shared journal, one stream for each repository; all its worktrees share it. */
export class JournalFactStore implements FactStore {
  constructor(
    private readonly durability: () => Durability,
    private readonly runner: ProcessRunner,
    private readonly now: () => number = Date.now,
  ) {}

  private async stream(root: string): Promise<string> {
    return `platform:repo-facts:${await lessonRepo(this.runner, root)}`;
  }

  private async entries(root: string) {
    const read = await this.durability().journal.read(await this.stream(root));
    return read.ok ? read.value : [];
  }

  async latest(root: string): Promise<string | null> {
    const last = (await this.entries(root)).findLast((e) => e.type === FACTS);
    return last ? JSON.stringify(last.data) : null;
  }

  async save(root: string, facts: RepoFacts): Promise<void> {
    await this.append(root, FACTS, { ...screenFacts(facts) });
  }

  async begin(root: string): Promise<boolean> {
    const last = (await this.entries(root)).findLast((e) => e.type === FACTS || e.type === BEGUN);
    const busy = last?.type === BEGUN && this.now() - Date.parse(last.at) < BUSY_MS;
    if (busy) return false;
    await this.append(root, BEGUN, {});
    return true;
  }

  private async append(root: string, type: string, data: Readonly<Record<string, unknown>>) {
    const at = new Date(this.now()).toISOString();
    const wrote = await appendStateEntry(
      this.durability(),
      await this.stream(root),
      type,
      at,
      data,
    );
    if (!wrote.ok) throw new Error(wrote.error.message);
  }
}

export function buildFactPorts(
  env: Readonly<Record<string, string | undefined>>,
  shipwrightRoot: string,
  durability: () => Durability,
): FactPorts {
  const runner = new BunProcessRunner({ reapGroup: true });
  return {
    env: buildEnvPorts(env, shipwrightRoot, durability),
    tests: testKnowledge(runner, env),
    store: new JournalFactStore(durability, runner),
  };
}

/** A tool inside the checkout, such as `.venv/bin/python`, is there only where the packages were installed. */
function runsHere(root: string, { command }: { readonly command: string }): boolean {
  const program = command.split(" ").find((word) => word !== "env" && !word.includes("=")) ?? "";
  return !program.includes("/") || existsSync(join(root, program));
}

export type FactsMode = "auto" | "read" | "off";

/** `auto` proves an unfamiliar repository by itself, `read` only uses what is known, `off` does neither. */
export function factsMode(env: Readonly<Record<string, string | undefined>>): FactsMode {
  const said = env.SHIPWRIGHT_REPO_FACTS?.trim().toLowerCase() ?? "";
  if (["off", "0", "false"].includes(said)) return "off";
  return said === "read" ? "read" : "auto";
}

/** The facts for a pipeline. Whatever goes wrong here leaves the run as it was without them. */
export function pipelineFacts(
  env: Readonly<Record<string, string | undefined>>,
  ports: () => FactPorts,
): RepoFactsPort | undefined {
  if (factsMode(env) === "off") return undefined;
  return {
    async proven(root, baseBranch) {
      try {
        const p = ports();
        const known =
          (await knownFacts(p, root, `origin/${baseBranch}`)) ??
          (await knownFacts(p, root, baseBranch));
        if (!known) return null;
        const facts = screenFacts({
          ...known.facts,
          commands: known.current.filter((c) => runsHere(root, c)),
        });
        return {
          testCmd: provenTest(facts.commands)?.command ?? "",
          note: factsNote(known.commit, facts.commands),
        };
      } catch {
        return null;
      }
    },
  };
}

import {
  type EnvPorts,
  ensureFacts,
  type FactPorts,
  type HydrateOutcome,
  hydrate,
} from "../../contexts/platform";

/** Set by the daemon for a pipeline in a worktree of its own: `full`, or `restore` for a used one. */
export const PREPARE_ENV = "SW_PREPARE_ENV";

const OFF = new Set(["0", "off", "false"]);

function firstLine({ problems, failure }: HydrateOutcome): string {
  const said = failure
    ? `\`${failure.command.join(" ")}\` failed: ${failure.tail.trim().split("\n").at(-1) ?? ""}`
    : (problems?.[0] ?? "unknown reason");
  return said.slice(0, 400);
}

function describe(o: HydrateOutcome): string {
  const secs = `${Math.round(o.durationMs / 1000)} s`;
  switch (o.status) {
    case "hit":
      return `  Packages restored from the cache (${secs})`;
    case "built":
      return `  Packages installed with the ${o.origin} recipe (${secs})`;
    case "skipped":
      return "  ⚠ No cached packages fit this checkout; its tests may miss some";
    case "no-recipe":
      return "  ○ No packages to install were recognised (`shipwright env init` can write a recipe)";
    default:
      return `  ⚠ The packages could not be installed, so tests may fail: ${firstLine(o)}`;
  }
}

/** Finds out which commands work here, once for each state of the project's files (ADR-0100). */
const learn = (facts: () => FactPorts, root: string): Promise<string> =>
  Promise.resolve()
    .then(() => ensureFacts(facts(), root, "HEAD"))
    .catch((cause: unknown) => `  ⚠ The repository's commands were not tried: ${String(cause)}`);

/**
 * Installs the project's packages into a daemon's fresh worktree, which git leaves without them
 * (ADR-0020). A worktree that an earlier try used may hold an agent's edits, so nothing is run
 * there: it gets a cached copy or none. The operator's own checkout is never touched.
 */
export function checkoutPreparer(
  env: Readonly<Record<string, string | undefined>>,
  ports: () => EnvPorts,
  facts?: () => FactPorts,
): ((repoRoot: string) => Promise<string>) | undefined {
  const mode = env[PREPARE_ENV];
  if ((mode !== "full" && mode !== "restore") || OFF.has(env.SW_ENV_CACHE ?? "")) return undefined;
  return async (repoRoot) => {
    const where = { root: repoRoot, dir: repoRoot, ref: "HEAD", worktree: false, detect: true };
    const said = describe(
      await hydrate(ports(), { ...where, restoreOnly: mode === "restore", trustWorktree: false }),
    );
    const tried = facts && mode === "full" ? await learn(facts, repoRoot) : "";
    return [said, tried].filter(Boolean).join("\n");
  };
}

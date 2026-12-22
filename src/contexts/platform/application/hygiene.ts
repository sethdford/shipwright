/** Application use case for `shipwright hygiene`. */
import type { AdapterError } from "../../../shared/kernel/ports";
import type { Result } from "../../../shared/kernel/result";
import {
  buildHygieneReport,
  buildPlatformHygieneReport,
  type HygieneFindings,
  inspect,
  renderHygieneHelp,
} from "../domain/hygiene";
import type { RepoFile } from "../domain/source-survey";

export interface HygienePort {
  repoRoot(): string;
  /** Every text file that git tracks. */
  trackedFiles(): Promise<Result<readonly RepoFile[], AdapterError>>;
  writeReportFile(relPath: string, content: string): Promise<string>;
  nowIso(): string;
}

export interface HygieneIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

const MOST_SHOWN = 20;

function listed(items: readonly string[]): readonly string[] {
  const rest = items.length - MOST_SHOWN;
  const shown = items.slice(0, MOST_SHOWN).map((item) => `  ${item}`);
  return rest > 0 ? [...shown, `  and ${rest} more`] : shown;
}

type Answer = (found: HygieneFindings, port: HygienePort) => Promise<readonly string[]>;

async function save(port: HygienePort, name: string, report: unknown): Promise<string> {
  return port.writeReportFile(`.claude/${name}.json`, JSON.stringify(report, null, 2));
}

const ANSWERS: Readonly<Record<string, Answer>> = {
  report: async (found, port) => {
    const report = buildHygieneReport(port.repoRoot(), found, port.nowIso());
    return [`Saved hygiene report to ${await save(port, "hygiene-report", report)}`];
  },
  structure: async (found) => [
    `${found.sources} source files, ${found.tests} test files`,
    found.missing.length > 0 ? `Missing: ${found.missing.join(", ")}` : "Nothing is missing.",
  ],
  naming: async (found) => [
    `${found.oddNames.length} file name(s) differ from the style of the rest`,
    ...listed(found.oddNames),
  ],
  "dead-code": async (found) => [
    `${found.neverMentioned.length} function(s) that nothing else mentions`,
    ...listed(found.neverMentioned),
  ],
  dependencies: async ({ packages }) => [
    `${packages.declared} declared, ${packages.unused.length} that nothing mentions`,
    ...listed(packages.unused),
  ],
  "platform-refactor": async (found, port) => {
    const report = buildPlatformHygieneReport(found, port.nowIso());
    const path = await save(port, "platform-hygiene", report);
    return [
      `${found.hardcodedFallbacks} hardcoded fallback(s) in ${found.scripts} scripts: ${path}`,
    ];
  },
};

export async function runHygiene(
  args: readonly string[],
  port: HygienePort,
  io: HygieneIO,
): Promise<number> {
  const [sub = "help"] = args;
  if (["help", "--help", "-h"].includes(sub)) {
    io.out(renderHygieneHelp());
    return 0;
  }
  const answer = ANSWERS[sub];
  if (!answer) {
    io.err(`Unknown subcommand: ${sub}`);
    return 1;
  }
  const files = await port.trackedFiles();
  if (!files.ok) {
    io.err(`Nothing was inspected: ${files.error.message}`);
    return 1;
  }
  for (const line of await answer(inspect(files.value), port)) io.out(line);
  return 0;
}

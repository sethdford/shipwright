import { basename, dirname, resolve } from "node:path";
import { detectSecretLeak, type LessonRunRef, type RunLessonsPort } from "../../contexts/delivery";
import {
  type LessonMode,
  type LessonRecord,
  type RunLessonPorts,
  recallLastAttempt,
  recallRunLessons,
  recordAttempt,
  recordCheckFailure,
  recordRepair,
  recordRunResult,
} from "../../contexts/learning";
import type { Durability } from "../../shared/kernel/durability";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { detectPromptInjection, sanitizeUntrusted } from "../agent/untrusted";
import { runOrFail } from "../process/run-or-fail";
import { appendStateEntry } from "../state/state-lease";

const LESSON = "learning.run-lesson";
const streamOf = (repo: string) => `learning:run-lessons:${repo}`;

/** Set for the build loop a pipeline starts: it learns as part of that run, in that repository. */
export const LESSON_RUN_ENV = "SHIPWRIGHT_LESSON_RUN";
export const LESSON_REPO_ENV = "SHIPWRIGHT_LESSON_REPO";

/** `owner/name` of the origin remote (never its credentials), or the folder's name. */
export async function lessonRepo(runner: ProcessRunner, repoRoot: string): Promise<string> {
  const git = async (...args: string[]) => {
    const argv = ["git", ...args];
    return (await runOrFail(runner, { argv, cwd: repoRoot, timeoutMs: 10_000 })).stdout.trim();
  };
  const m = /^(?:https?:\/\/|ssh:\/\/|git@)\S*?[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(
    await git("config", "--get", "remote.origin.url"),
  );
  if (m?.[1]) return m[1].toLowerCase();
  // The daemon gives each issue its own worktree; they all share the main checkout's lessons.
  const common = await git("rev-parse", "--path-format=absolute", "--git-common-dir");
  return basename(common.endsWith("/.git") ? dirname(common) : resolve(repoRoot));
}

/** Text from agents and tests that is safe to show to later agents, or null. */
export function screenLessonText(text: string): string | null {
  const clean = sanitizeUntrusted(text).trim();
  if (!clean || detectPromptInjection(text) || detectPromptInjection(clean)) return null;
  return detectSecretLeak(`+${clean.replaceAll("\n", "\n+")}`).length > 0 ? null : clean;
}

export async function readRunLessons(
  durability: Durability,
  repo: string,
): Promise<readonly LessonRecord[]> {
  const entries = await durability.journal.read(streamOf(repo));
  if (!entries.ok) throw new Error(entries.error.message);
  return entries.value
    .filter((e) => e.type === LESSON)
    .map((e) => e.data as unknown as LessonRecord);
}

function parseMode(raw: string | undefined): LessonMode {
  const v = raw?.trim().toLowerCase();
  return v === "always" || v === "off" ? v : "trial";
}

/** Learning is a help, not a gate: when its store fails, the run goes on and says so once. */
export class DurabilityRunLessons implements RunLessonsPort {
  private readonly ports: RunLessonPorts;
  private readonly mode: LessonMode;
  private readonly repos = new Map<string, Promise<string>>();
  private warned = false;

  constructor(
    private readonly env: Readonly<Record<string, string | undefined>>,
    durability: Durability,
    private readonly runner: ProcessRunner,
  ) {
    this.mode = parseMode(env.SHIPWRIGHT_RUN_LESSONS);
    this.ports = {
      log: {
        read: (repo) => readRunLessons(durability, repo),
        append: async (record) => {
          const data = { ...record };
          const res = await appendStateEntry(
            durability,
            streamOf(record.repo),
            LESSON,
            record.at,
            data,
          );
          if (!res.ok) throw new Error(res.error.message);
        },
      },
      screen: screenLessonText,
      now: () => Date.now(),
    };
  }

  recall: RunLessonsPort["recall"] = (ref, query) =>
    // The pipeline already put the lessons for the task in the goal of the loop it started.
    this.isPartOfRun() && !query.error
      ? Promise.resolve("")
      : this.attempt(ref, "", (run) => recallRunLessons(this.ports, run, query, this.mode));

  lastAttempt: RunLessonsPort["lastAttempt"] = (ref, issue) =>
    this.attempt(ref, "", (run) => recallLastAttempt(this.ports, run, issue));

  attemptEnded: RunLessonsPort["attemptEnded"] = (ref, issue, failure) =>
    this.attempt(ref, undefined, (run) => recordAttempt(this.ports, run, issue, failure));

  checkFailed: RunLessonsPort["checkFailed"] = (ref, failure) =>
    this.attempt(ref, undefined, (run) => recordCheckFailure(this.ports, run, failure));

  repaired: RunLessonsPort["repaired"] = (ref, repair) =>
    this.attempt(ref, undefined, async (run) => {
      await recordRepair(this.ports, run, repair);
    });

  finished: RunLessonsPort["finished"] = async (ref, result) => {
    // Only the pipeline knows how the whole run ended.
    if (this.isPartOfRun()) return;
    await this.attempt(ref, undefined, (run) => recordRunResult(this.ports, run, result));
  };

  private isPartOfRun(): boolean {
    return Boolean(this.env[LESSON_RUN_ENV]);
  }

  private async attempt<T>(
    ref: LessonRunRef,
    fallback: T,
    fn: (run: { repo: string; runId: string }) => Promise<T>,
  ): Promise<T> {
    if (this.mode === "off") return fallback;
    const root = this.env[LESSON_REPO_ENV] || ref.repoRoot;
    try {
      const repo = this.repos.get(root) ?? lessonRepo(this.runner, root);
      this.repos.set(root, repo);
      return await fn({ repo: await repo, runId: this.env[LESSON_RUN_ENV] || ref.runId });
    } catch (cause) {
      if (!this.warned) process.stderr.write(`  ⚠ Lessons are unavailable: ${String(cause)}\n`);
      this.warned = true;
      return fallback;
    }
  }
}

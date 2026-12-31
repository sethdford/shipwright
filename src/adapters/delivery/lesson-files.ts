/**
 * Lessons on their way to another machine, one file for each run (ADR-0096). The store stays the only
 * place that runs read them from: files are written from it, and taken back into it.
 */
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  fromLessonFiles,
  type LessonFileCounts,
  lessonFolder,
  toLessonFiles,
} from "../../contexts/learning";
import type { Durability } from "../../shared/kernel/durability";
import { appendRunLessons, readRunLessons, screenLessonText } from "./run-lessons";

const MAX_FILE_BYTES = 1_000_000;

export async function writeLessonFiles(
  durability: Durability,
  repo: string,
  dir: string,
): Promise<LessonFileCounts> {
  const records = await readRunLessons(durability, repo);
  const files = toLessonFiles(records);
  const folder = join(dir, lessonFolder(repo));
  mkdirSync(folder, { recursive: true });
  for (const { name, text } of files) writeFileSync(join(folder, name), text);
  return { runs: files.length, records: records.length, refused: 0 };
}

function textsIn(folder: string): readonly string[] {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch (cause) {
    // No run of this repository has kept a lesson yet.
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw cause;
  }
  return names
    .map((name) => join(folder, name))
    .filter((path) => {
      const at = lstatSync(path);
      return at.isFile() && at.size <= MAX_FILE_BYTES;
    })
    .map((path) => readFileSync(path, "utf8"));
}

/** Adds what the store does not have yet. A line that does not fit is counted and left out. */
export async function readLessonFiles(
  durability: Durability,
  repo: string,
  dir: string,
): Promise<LessonFileCounts> {
  const known = await readRunLessons(durability, repo);
  const texts = textsIn(join(dir, lessonFolder(repo)));
  const { records, refused } = fromLessonFiles(texts, repo, known, screenLessonText);
  await appendRunLessons(durability, repo, records);
  return { runs: new Set(records.map((r) => r.runId)).size, records: records.length, refused };
}

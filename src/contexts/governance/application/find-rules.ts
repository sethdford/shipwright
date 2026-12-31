import type { AdapterError } from "../../../shared/kernel/ports";
import { ok, type Result } from "../../../shared/kernel/result";
import {
  type BannedImport,
  bannedImports,
  importRule,
  mineVersions,
  type Texts,
} from "../domain/mine-config-rules";
import {
  GENERATED_HINT,
  generatedMark,
  type MarkedFile,
  type Mined,
  mineChangeNotes,
  mineGenerated,
} from "../domain/mine-rules";
import type { MinedRules } from "../domain/repo-rule";
import type { DocSource, RepoDocs, RepoHistory } from "../ports";

const CONFIGS = [
  "pyproject.toml",
  "ruff.toml",
  "package.json",
  ".eslintrc.json",
  "go.mod",
  "Cargo.toml",
];
const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const CHANGES = 300;
const MARKED = 20;
/** Files that other tools own, or that only repeat what is elsewhere. */
const NOT_OURS = /(?:^|\/)(?:node_modules|vendor|third_party|dist)\/|(?:lock|lockb|\.sum)$|-lock\./;

async function readAll(
  repo: RepoDocs,
  source: DocSource,
  paths: readonly string[],
): Promise<Texts> {
  const pairs = await Promise.all(
    paths.map(async (path) => [path, await repo.read(source, path)] as const),
  );
  return Object.fromEntries(pairs.flatMap(([path, text]) => (text.ok ? [[path, text.value]] : [])));
}

async function markedFiles(
  repo: RepoDocs,
  history: RepoHistory,
  source: DocSource,
): Promise<Result<readonly MarkedFile[], AdapterError>> {
  const found = await history.filesWith(source, GENERATED_HINT);
  if (!found.ok) return found;
  const texts = await readAll(
    repo,
    source,
    found.value.filter((p) => !NOT_OURS.test(p)).slice(0, 100),
  );
  const marked = Object.entries(texts).flatMap(([path, text]) => {
    const marker = generatedMark(text);
    return marker ? [{ path, marker }] : [];
  });
  return ok(marked.slice(0, MARKED));
}

/** A line that imports `module`, in the words of the languages whose linters are read. */
const importOf = ({ module }: BannedImport): string => {
  const name = module.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return `^[[:space:]]*(import[[:space:]]+${name}([[:space:],.]|$)|from[[:space:]]+${name}([[:space:].]))|(from|import|require\\()[[:space:]]*["']${name}["']`;
};

/**
 * Looks for rules that the repository shows by itself, and against each for places that break it. No model is
 * asked. A rule that the repository does not keep is refused with the reason (ADR-0101).
 */
export async function findRules(
  repo: RepoDocs,
  history: RepoHistory,
  source: DocSource,
): Promise<Result<MinedRules, AdapterError>> {
  const tracked = await repo.list(source, ["."]);
  if (!tracked.ok) return tracked;
  const changes = await history.changes(source, CHANGES);
  if (!changes.ok) return changes;
  const texts = await readAll(
    repo,
    source,
    CONFIGS.filter((p) => tracked.value.includes(p)),
  );
  const flows = await readAll(
    repo,
    source,
    tracked.value.filter((p) => WORKFLOW.test(p)),
  );
  const banned: Mined[] = [];
  for (const b of bannedImports(texts)) {
    const used = await history.filesWith(source, importOf(b));
    if (!used.ok) return used;
    banned.push(importRule(b, used.value));
  }
  const marked = await markedFiles(repo, history, source);
  if (!marked.ok) return marked;
  const mined: readonly (Mined | null)[] = [
    mineChangeNotes(tracked.value, changes.value),
    mineGenerated(marked.value, changes.value),
    ...mineVersions(texts, Object.values(flows)),
    ...banned,
  ];
  return ok({
    rules: mined.flatMap((m) => (m && "rule" in m ? [m.rule] : [])),
    refused: mined.flatMap((m) => (m && "refused" in m ? [m.refused] : [])),
  });
}

/**
 * The rules for test files, applied to only the files named (#9280). The acceptance test writer's
 * tests are checked with it before they are proven red and locked: a locked test that breaks
 * `bun run arch` can never be fixed, because nobody may edit it. The rules themselves stay in
 * tools/arch; this only points them at given files.
 *
 *   bun tools/test-rules/test-rules.ts <file...>    (package.json: `bun run arch:tests <file...>`)
 *
 * Applies TEST-ISOLATION, TEST-COMPLETION and TEST-ASSERT to bash suites, F11-STAT to bash scripts,
 * and every error-severity ast-grep rule (such as F10-bash-github-writes) to each file. Only safe
 * repo-relative paths that exist are read; flags (and `--`) are ignored. Prints the findings on
 * stdout. Exit 0 = clean, 1 = findings, 2 = the check could not run.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseScan } from "../arch/findings-ratchet";
import { loadRules, ROOT } from "../arch/rule-catalog";
import {
  findBsdFirstStatViolations,
  findCompletionViolations,
  findShadowedAssertViolations,
} from "../arch/test-completion";
import { findIsolationViolations, SUITE_GLOBS } from "../arch/test-isolation";

const SCANNED = /\.(ts|tsx|mts|cts|sh|bash)$/;
// The only stderr lines with "error" that ast-grep prints when error-severity matches exist.
const EXPECTED =
  /^(Error: \d+ error\(s\) found in code\.|Help: Scan succeeded and found error level diagnostics.*)$/;

/** The files under `root` among `args`: repo-relative, no `..`, not a flag. */
export function safePaths(args: readonly string[], root = ROOT): string[] {
  return args.filter((p) => {
    if (p === "" || p.startsWith("-") || p.startsWith("/") || p.split(/[\\/]/).includes(".."))
      return false;
    const abs = join(root, p);
    return existsSync(abs) && statSync(abs).isFile();
  });
}

function bashRules(file: string, text: string): string[] {
  const suite = SUITE_GLOBS.some((g) => new Bun.Glob(g).match(file));
  const scripts = file.startsWith("scripts/");
  return [
    ...(suite ? findIsolationViolations(file, text) : []),
    ...(suite ? findCompletionViolations(file, text) : []),
    ...(suite ? findShadowedAssertViolations(file, text) : []),
    ...(scripts ? findBsdFirstStatViolations(file, text) : []),
  ];
}

/** Error-severity ast-grep findings on `files`, with this repository's rules. */
async function astRules(files: readonly string[], root: string): Promise<string[]> {
  const scanned = files.filter((f) => SCANNED.test(f));
  if (scanned.length === 0) return [];
  const rules = await loadRules();
  const errors = new Map(rules.filter((r) => r.severity === "error").map((r) => [r.id, r]));
  const proc = Bun.spawn(
    [
      join(ROOT, "node_modules/.bin/ast-grep"),
      "scan",
      "--config",
      join(ROOT, "sgconfig.yml"),
      "--json=stream",
      "--color=never",
      ...scanned,
    ],
    { cwd: root, stdout: "pipe", stderr: "pipe" },
  );
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (stderr.split("\n").some((l) => /\berror\b/i.test(l) && !EXPECTED.test(l))) {
    throw new Error(`ast-grep scan reported errors:\n${stderr}`);
  }
  return parseScan(stdout)
    .filter((f) => errors.has(f.ruleId))
    .map((f) => `${f.ruleId} ${f.file}:${f.line} — ${f.message || errors.get(f.ruleId)?.message}`);
}

/** Every finding of the rules for test files on `files` (relative to `root`). */
export async function findTestRuleViolations(
  files: readonly string[],
  root = ROOT,
): Promise<string[]> {
  const safe = safePaths(files, root);
  const bash = safe
    .filter((f) => f.endsWith(".sh"))
    .flatMap((f) => bashRules(f, readFileSync(join(root, f), "utf8")));
  return [...bash, ...(await astRules(safe, root))];
}

if (import.meta.main) {
  try {
    const found = await findTestRuleViolations(Bun.argv.slice(2), process.cwd());
    for (const f of found) console.log(f);
    process.exit(found.length ? 1 : 0);
  } catch (e) {
    console.error(`test-rules: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  }
}

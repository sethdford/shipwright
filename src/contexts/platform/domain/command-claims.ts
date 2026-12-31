import { PLAIN_COMMAND, type Role } from "./repo-facts";

/**
 * Commands that a repository says it has: in its own project files, its CI and its guides. Each is a claim until
 * it ran. Only known build tools are read, as plain words: a claim is never a shell line (#8534).
 */
export interface Claim {
  readonly role: Role;
  readonly command: string;
  readonly from: string;
}

const VERBS: readonly (readonly [Role, string])[] = [
  ["test", "tests?"],
  ["lint", "lint|typecheck|type-check|check"],
  ["build", "build|compile"],
];

/** The tools whose verb is their next word, such as `npm run lint`, `make test` and `./gradlew check`. */
const BY_VERB =
  /^(?:(?:npm|pnpm|yarn|bun) (?:run )?|make |just |task |go |cargo |\.\/gradlew |gradle )(\S+)/;

/** Tools that do one thing, however they are started. */
const BY_TOOL: readonly (readonly [Role, RegExp])[] = [
  ["test", /^(?:uv run |poetry run |pipenv run )?(?:python3? -m )?(?:pytest|tox|nox)(?: |$)/],
  ["test", /^(?:npx |pnpm |yarn |bunx )?(?:vitest|jest|mocha)(?: |$)/],
  ["test", /^(?:\.\/mvnw|mvn) (?:-\S+ )*(?:test|verify)$/],
  ["test", /^(?:bundle exec )?rspec(?: |$)/],
  ["lint", /^(?:uv run |poetry run )?(?:ruff check|flake8|mypy|pyright)(?: |$)/],
  ["lint", /^(?:npx |pnpm |yarn |bunx )?(?:eslint|tsc --noEmit|biome (?:check|ci|lint))(?: |$)/],
  ["lint", /^(?:cargo clippy|cargo fmt --(?:all --)? ?--?check|go vet|golangci-lint run)(?: |$)/],
];

/** Flags that change files or publish; such a command is not run to see whether it works. */
const WRITES =
  /(?:^| )(?:--fix|--write|--unsafe-fixes|-u|--update\S*|--watch|publish|deploy|release|install)(?: |=|$)/;

/** What a command is for, or null when it is not a command that Shipwright runs to try it. */
export function roleOf(command: string): Role | null {
  if (!PLAIN_COMMAND.test(command) || WRITES.test(command)) return null;
  const tool = BY_TOOL.find(([, pattern]) => pattern.test(command));
  if (tool) return tool[0];
  const verb = BY_VERB.exec(command)?.[1];
  if (!verb) return null;
  return (
    VERBS.find(([, words]) => new RegExp(`^(?:${words})(?:[:-][\\w:-]+)?$`).test(verb))?.[0] ?? null
  );
}

const claimsOf = (lines: readonly string[], from: string): readonly Claim[] =>
  lines.flatMap((line) => {
    const command = line.trim().replace(/^\$ /, "").replace(/\s+/g, " ");
    const role = roleOf(command);
    return role ? [{ role, command, from }] : [];
  });

/** The `run:` lines of a GitHub workflow. Lines with an expression or shell syntax are no plain commands. */
export function workflowClaims(text: string, from: string): readonly Claim[] {
  const lines = text.split("\n").map((line) => line.replace(/^\s*(?:- )?run:\s*/, ""));
  return claimsOf(
    lines.map((line) => line.replace(/^(["'])(.*)\1$/, "$2")),
    from,
  );
}

/** Commands in backticks and in code blocks of a guide such as CONTRIBUTING.md. */
export function guideClaims(text: string, from: string): readonly Claim[] {
  const inline = [...text.matchAll(/(?<!`)`([^`\n]+)`(?!`)/g)].map((m) => m[1] ?? "");
  const blocks = [...text.matchAll(/^```[^\n]*\n([\s\S]*?)^```/gm)].flatMap((m) =>
    (m[1] ?? "").split("\n"),
  );
  return claimsOf([...inline, ...blocks], from);
}

/** Each command once, in the order given: the first place that names it is its source. */
export function uniqueClaims(claims: readonly Claim[]): readonly Claim[] {
  const seen = new Set<string>();
  return claims.filter((c) => {
    if (seen.has(c.command)) return false;
    seen.add(c.command);
    return true;
  });
}

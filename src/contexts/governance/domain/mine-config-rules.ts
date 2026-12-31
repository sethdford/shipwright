import type { Mined } from "./mine-rules";
import { plainLine } from "./repo-rule";

/** Texts of the repository's files by path; only files that are there. */
export type Texts = Readonly<Record<string, string>>;

interface Language {
  readonly name: string;
  readonly file: string;
  /** The line that says the oldest supported version. */
  readonly line: RegExp;
  readonly paths: string;
  /** The setting of a GitHub workflow that lists the versions it tests. */
  readonly matrix: RegExp;
}

const LANGUAGES: readonly Language[] = [
  {
    name: "Python",
    file: "pyproject.toml",
    line: /^requires-python ?= ?["']>= ?(\d+\.\d+)/,
    paths: "**/*.py",
    matrix: /python-version:\s*\[([^\]]*)\]/g,
  },
  {
    name: "Node.js",
    file: "package.json",
    line: /^"node": ?"(?:>=|\^) ?(\d+)/,
    paths: "**/*.js",
    matrix: /node-version:\s*\[([^\]]*)\]/g,
  },
  {
    name: "Go",
    file: "go.mod",
    line: /^go (\d+\.\d+)/,
    paths: "**/*.go",
    matrix: /go-version:\s*\[([^\]]*)\]/g,
  },
  {
    name: "Rust",
    file: "Cargo.toml",
    line: /^rust-version ?= ?["'](\d+\.\d+)/,
    paths: "**/*.rs",
    matrix: /(?:toolchain|rust):\s*\[([^\]]*)\]/g,
  },
];

const NODE_PATHS = ["**/*.js", "**/*.mjs", "**/*.cjs", "**/*.ts", "**/*.tsx", "**/*.jsx"];

const asNumber = (version: string): number => {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  return major * 1000 + minor;
};

/** The versions that the workflows test, the oldest first. */
function tested(language: Language, workflows: readonly string[]): readonly string[] {
  const lists = workflows.flatMap((text) => [...text.matchAll(language.matrix)]);
  const versions = lists.flatMap((m) => (m[1] ?? "").match(/\d+(?:\.\d+)?/g) ?? []);
  return [...new Set(versions)].sort((a, b) => asNumber(a) - asNumber(b));
}

function versionRule(language: Language, texts: Texts, workflows: readonly string[]): Mined[] {
  const lines = (texts[language.file] ?? "").split("\n").map((l) => l.trim());
  const line = lines.find((l) => language.line.test(l));
  const version = line && language.line.exec(line)?.[1];
  if (!line || !version) return [];
  const title = `Code runs on ${language.name} ${version} and later`;
  const [oldest] = tested(language, workflows);
  if (oldest && asNumber(oldest) !== asNumber(version)) {
    const why = `${language.file} says ${version}, and the oldest version that the workflows test is ${oldest}`;
    return [{ refused: { title, why } }];
  }
  const rule = {
    id: `rule-oldest-${language.name.toLowerCase().replace(/\W/g, "")}`,
    title,
    rule: `This project supports ${language.name} ${version}. Use no syntax and no library function that is newer.`,
    appliesTo: language.name === "Node.js" ? NODE_PATHS : [language.paths],
    holdsWhile: [`${language.file} :: ${line.replace(/,$/, "")}`],
    check: {},
    evidence: [
      `\`${language.file}\` says \`${plainLine(line)}\``,
      ...(oldest ? [`The workflows test ${language.name} ${oldest}`] : []),
    ],
    exceptions: [],
  };
  return [{ rule }];
}

/** The oldest version of each language that the code has to run on. */
export const mineVersions = (texts: Texts, workflows: readonly string[]): readonly Mined[] =>
  LANGUAGES.flatMap((language) => versionRule(language, texts, workflows));

export interface BannedImport {
  readonly module: string;
  readonly message: string;
  /** Where it is banned: the file and its line. */
  readonly file: string;
  readonly line: string;
  readonly paths: readonly string[];
}

function bannedByRuff(texts: Texts): readonly BannedImport[] {
  return ["pyproject.toml", "ruff.toml"].flatMap((file) =>
    [...(texts[file] ?? "").matchAll(/^"([\w.]+)"\.msg\s*=\s*"([^"\n]*)"$/gm)].map((m) => ({
      module: m[1] ?? "",
      message: m[2] ?? "",
      file,
      line: m[0],
      paths: ["**/*.py"],
    })),
  );
}

type Json = { readonly [key: string]: unknown };
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What one entry of ESLint's `no-restricted-imports` names. */
function restricted(entry: unknown): readonly { name: string; message: string }[] {
  if (typeof entry === "string") return [{ name: entry, message: "" }];
  if (Array.isArray(entry)) return entry.flatMap(restricted);
  if (!isObject(entry)) return [];
  if (typeof entry.name === "string") {
    return [{ name: entry.name, message: typeof entry.message === "string" ? entry.message : "" }];
  }
  return restricted(entry.paths);
}

function rulesIn(text: string): Json {
  try {
    const parsed: unknown = JSON.parse(text);
    const config = isObject(parsed) && isObject(parsed.eslintConfig) ? parsed.eslintConfig : parsed;
    return isObject(config) && isObject(config.rules) ? config.rules : {};
  } catch {
    return {};
  }
}

function bannedByEslint(texts: Texts): readonly BannedImport[] {
  return [".eslintrc.json", "package.json"].flatMap((file) => {
    const setting = rulesIn(texts[file] ?? "")["no-restricted-imports"];
    if (!Array.isArray(setting) || setting[0] === "off" || setting[0] === 0) return [];
    return restricted(setting.slice(1)).map(({ name, message }) => ({
      module: name,
      message,
      file,
      line: `"${name}"`,
      paths: NODE_PATHS,
    }));
  });
}

/** Modules that the settings of the project's linter forbid. */
export const bannedImports = (texts: Texts): readonly BannedImport[] =>
  [...bannedByRuff(texts), ...bannedByEslint(texts)].filter((b) => /^[\w@./-]+$/.test(b.module));

/** The rule for a banned module, unless the code that is there imports it anyway. */
export function importRule(banned: BannedImport, usedIn: readonly string[]): Mined {
  const title = `Nothing imports ${banned.module}`;
  if (usedIn.length > 0) return { refused: { title, why: `${usedIn[0]} does` } };
  const rule = {
    id: `rule-no-${banned.module.replace(/\W+/g, "-").replace(/^-|-$/g, "").toLowerCase()}`,
    title,
    rule: [`Do not import \`${banned.module}\`.`, plainLine(banned.message)].join(" ").trim(),
    appliesTo: banned.paths,
    holdsWhile: [`${banned.file} :: ${banned.line}`],
    check: { forbids: [banned.module] },
    evidence: [`The linter's settings in \`${banned.file}\` forbid it, and no file imports it`],
    exceptions: [],
  };
  return { rule };
}

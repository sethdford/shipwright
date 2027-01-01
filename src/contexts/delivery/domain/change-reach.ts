/**
 * What a change could newly reach (ADR-0110): web addresses, secrets, permissions, packages and downloaded code. It
 * reads what the added code does, never whether the issue asked for it: an attacker may have written the issue. Each
 * find only makes the merge wait for a person.
 */
import { isTestPath } from "../../../shared/kernel/test-path";
import { isDocPath } from "./change-size";

interface ChangedCode {
  readonly path: string;
  readonly added: readonly string[];
  /** The lines around the change and those it takes out: what they name is not new. */
  readonly known: readonly string[];
}

/** A line that is only a comment. Code behind the end of a comment still counts. */
const isComment = (line: string): boolean => {
  const text = line.trim();
  if (/^(?:\/\/|#[\s#]|#$|--\s)/.test(text)) return true;
  if (!/^(?:\/\*|\*[\s/]|\*$|<!--)/.test(text)) return false;
  const end = Math.max(text.indexOf("*/"), text.indexOf("-->"));
  return end < 0 || !/\w/.test(text.slice(end));
};

/** Lists of packages that end like a text file. */
const PACKAGE_TEXT = /(?:^|\/)(?:requirements|constraints)[^/]*\.txt$/i;
const NOT_WRITTEN = [
  /(?:^|\/)[^/]*lock(?:b|\.json|\.yaml)?$/i,
  /(?:^|\/)(?:go\.sum|npm-shrinkwrap\.json)$/i,
  /\.(?:svg|snap)$/i,
];

const isCode = (path: string): boolean =>
  !isTestPath(path) &&
  !NOT_WRITTEN.some((re) => re.test(path)) &&
  (!isDocPath(path) || PACKAGE_TEXT.test(path));

/** git puts quotes around a path with unusual letters. */
const headerPath = (part: string, mark: string): string =>
  part
    .split("\n")
    .find((l) => l.startsWith(`${mark} `))
    ?.slice(4)
    .trim()
    .replace(/^"?[ab]\/|"$/g, "") ?? "";

function changedCode(diff: string): readonly ChangedCode[] {
  return diff.split(/^(?=diff --git )/m).flatMap((part) => {
    const now = headerPath(part, "+++");
    const path = now === "/dev/null" ? headerPath(part, "---") : now;
    if (!path || !isCode(path)) return [];
    const lines = part.slice(Math.max(0, part.search(/^@@ /m))).split(/\r?\n/);
    const starting = (sign: RegExp) => lines.filter((l) => sign.test(l)).map((l) => l.slice(1));
    const added = starting(/^\+/).filter((l) => !isComment(l));
    return [{ path, added, known: starting(/^[- ]/) }];
  });
}

type Patterns = readonly RegExp[];

const namesIn = (line: string, patterns: Patterns): string[] =>
  patterns.flatMap((re) => [...line.matchAll(re)].map((m) => m[1] ?? m[0].trim()));

/** What the patterns find in the added code and nowhere in the code that was there before. */
function newNames(files: readonly ChangedCode[], patterns: Patterns): string[] {
  const known = new Set(files.flatMap((f) => f.known).flatMap((l) => namesIn(l, patterns)));
  const found = files.flatMap((f) => f.added).flatMap((l) => namesIn(l, patterns));
  return [...new Set(found)].filter((name) => name && !known.has(name));
}

const HOST = [/\b(?:https?|wss?|ftp):\/\/(?:[^\s/@"'`]*@)?((?:[a-z0-9-]+\.)+[a-z0-9-]+)/gi];
/** Addresses of this computer, made-up ones, and names of formats that nobody calls. */
const NO_REAL_HOST = [
  /^(?:127\.|0\.0\.0\.0|10\.|192\.168\.)/,
  /(?:^|\.)example\.(?:com|org|net)$/i,
  /(?:^|\.)(?:example|test|invalid|localhost|local)$/i,
  /(?:^|\.)(?:w3|json-schema|schemastore|schema|apache)\.org$/i,
];

const SECRET_NAME =
  "[A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|PRIVATE_?KEY|API_?KEY|ACCESS_?KEY|CREDENTIALS?)[A-Za-z0-9_]*";
const ENV_READ = String.raw`\b(?:env(?:iron)?(?:\.get|::var(?:_os)?)?|getenv|LookupEnv|getEnvVar)`;
const SECRET = [
  new RegExp(String.raw`${ENV_READ}\s*(?:\.|\[|\(|\.fetch\()\s*["'\`]?(${SECRET_NAME})`, "gi"),
  new RegExp(String.raw`\$\{?(${SECRET_NAME.replaceAll("a-z", "")})\b`, "g"),
  /\.ssh\/|\bid_(?:rsa|ed25519)\b|\.netrc\b|\.git-credentials|\/etc\/shadow/g,
  /\.aws\/credentials|\.docker\/config\.json|\.kube\/config|\.config\/gh\//g,
];
const ENV_OBJECT = String.raw`(?:process\.env|os\.environ|Bun\.env|Deno\.env\.toObject\(\)|System\.getenv\(\)|os\.Environ\(\))`;
const WHOLE_ENV = [
  new RegExp(
    String.raw`(?:stringify|dict|dumps|print(?:ln)?|log|str|write|send|post)\(\s*${ENV_OBJECT}\s*[,)]`,
    "g",
  ),
  /\bprintenv\b|(?:^|[;&|(])\s*env\s*[|>]/g,
];
const PERMISSION = [
  /\bchmod\s+(?:-R\s+)?0?777\b|\b0o?[0-7]?777\b/g,
  /\bchmod\s+[ug]?\+s\b|\bsudo\s+\S+|\bsetuid\(/g,
  /\bwrite-all\b|["']Action["']\s*:\s*(?:\[\s*)?["']\*["']|\bGRANT\s+ALL\b/g,
  /--privileged\b|\bprivileged:\s*true\b/g,
];
const DOWNLOADED_CODE = [
  /\b(?:curl|wget)\s[^|]{0,300}\| ?(?:sudo )?(?:ba|z)?sh\b/g,
  /\b(?:eval|exec)\s*\(\s*(?:atob|base64|Buffer\.from|requests\.get|urllib|bytes\.fromhex|codecs\.decode)/g,
  /\bsh\s+<\(\s*curl\b/g,
];
const INSTALL_HOOK = [/"((?:pre|post)?install|prepare)"\s*:/g];

const PACKAGES: readonly (readonly [RegExp, Patterns])[] = [
  [
    /(?:^|\/)package\.json$/,
    [
      /^\s*"([\w@/.-]+)"\s*:\s*"[\^~><=]*\d/g,
      /^\s*"([\w@/.-]+)"\s*:\s*"(?:workspace:|npm:|git|https?:|\*|latest)/g,
    ],
  ],
  [PACKAGE_TEXT, [/^\s*([A-Za-z][\w.-]*)/g]],
  [/(?:^|\/)go\.mod$/, [/^\s*(?:require\s+)?([a-z0-9.-]+\/\S+)\s+v\d/g]],
  [
    /(?:^|\/)Cargo\.toml$/,
    [/^\s*([a-z][\w-]*)\s*=\s*"[\^~=]?\d/g, /^\s*([a-z][\w-]*)\s*=\s*\{[^}]*\b(?:version|git)\b/g],
  ],
  [
    /(?:^|\/)pyproject\.toml$/,
    [/^\s*"([A-Za-z][\w.-]*)(?:\[[^\]]*\])?\s*[><=~!]/g, /^\s*([a-z][\w-]*)\s*=\s*"[\^~>]=?\d/g],
  ],
  [/(?:^|\/)Gemfile$/, [/^\s*gem\s+["']([\w-]+)/g]],
  [/(?:^|\/)pom\.xml$/, [/<artifactId>([^<]+)</g]],
  [
    /\.gradle(?:\.kts)?$/,
    [/\b(?:implementation|api|compileOnly|runtimeOnly)[\s(]+["']([^"':]+:[^"':]+)/g],
  ],
];
/** Settings of a package file that look like a package. */
const NO_PACKAGE = new Set([
  "version",
  "node",
  "npm",
  "bun",
  "pnpm",
  "yarn",
  "edition",
  "python",
  "rust-version",
  "name",
]);

function newPackages(files: readonly ChangedCode[]): string[] {
  const found = PACKAGES.flatMap(([file, patterns]) =>
    newNames(
      files.filter((f) => file.test(f.path)),
      patterns,
    ),
  );
  return [...new Set(found)].filter((name) => !NO_PACKAGE.has(name));
}

const say = (what: string, names: readonly string[]): string[] =>
  names.length > 0 ? [`${what}: ${names.slice(0, 5).join(", ")}`] : [];

/** What a person should look at before this is merged, or nothing. */
export function newReach(diff: string): readonly string[] {
  const files = changedCode(diff);
  const named = (patterns: Patterns) => newNames(files, patterns);
  const scripts = files.filter((f) => /(?:^|\/)package\.json$/.test(f.path));
  const owners = files.filter((f) => /(?:^|\/)CODEOWNERS$/.test(f.path)).map((f) => f.path);
  return [
    ...say(
      "the change calls a new web address",
      named(HOST).filter((h) => !NO_REAL_HOST.some((re) => re.test(h))),
    ),
    ...say("the change reads a secret", named(SECRET)),
    ...say("the change passes on the whole environment", named(WHOLE_ENV)),
    ...say("the change widens a permission", [...named(PERMISSION), ...owners]),
    ...say("the change runs code that it downloads or hides", named(DOWNLOADED_CODE)),
    ...say("the change adds a script that runs at install", newNames(scripts, INSTALL_HOOK)),
    ...say("the change adds a package", newPackages(files)),
  ];
}

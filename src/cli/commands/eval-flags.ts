import type { EvalAuditOptions, EvalRunOptions, MineRepoOptions } from "../../contexts/quality";
import { lookUp } from "../../shared/kernel/flags";

export type ScoreOrRatchetFlags = {
  readonly sub: "score" | "ratchet";
  readonly files: Record<string, string>;
  readonly k: number;
  readonly json: boolean;
};

export type MineFlags = {
  readonly sub: "mine";
  readonly opts: MineRepoOptions;
  readonly json: boolean;
};

export type RunEvalFlags = {
  readonly sub: "run";
  readonly opts: EvalRunOptions;
  readonly json: boolean;
};

export type AuditEvalFlags = {
  readonly sub: "audit";
  readonly opts: EvalAuditOptions;
  readonly json: boolean;
};

export type MutateGatesFlags = {
  readonly sub: "mutate-gates";
  readonly json: boolean;
};

export type ProbesEvalFlags = {
  readonly sub: "probes";
  readonly files: readonly string[];
  readonly demo: boolean;
  readonly json: boolean;
};

export type ParsedEvalFlags =
  | ScoreOrRatchetFlags
  | MineFlags
  | RunEvalFlags
  | AuditEvalFlags
  | MutateGatesFlags
  | ProbesEvalFlags;

function parseBoundedInt(raw: string, flag: string, min: number, max: number): number | string {
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : `${flag} must be ${min} to ${max}`;
}

/** `--json`, and options with a value, by name without the dashes. A string says what is wrong. */
function readPairs(
  rest: readonly string[],
  allowed: readonly string[],
): { readonly json: boolean; readonly values: Record<string, string> } | string {
  const values: Record<string, string> = {};
  let json = false;
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i] ?? "";
    if (flag === "--json") {
      json = true;
      continue;
    }
    const value = rest[++i];
    if (value === undefined || value.startsWith("--")) return `${flag} needs a value`;
    if (!allowed.includes(flag)) return `unknown option: ${flag}`;
    values[flag.slice(2)] = value;
  }
  return { json, values };
}

function parseMineFlags(rest: readonly string[]): MineFlags | string {
  const read = readPairs(rest, ["--limit", "--split", "--repo", "--since", "--out"]);
  if (typeof read === "string") return read;
  const { limit: rawLimit = "20", split = "auto", repo, since, out: outFile } = read.values;
  const limit = parseBoundedInt(rawLimit, "--limit", 1, 100);
  if (typeof limit === "string") return limit;
  if (split !== "auto" && split !== "dev" && split !== "holdout") {
    return "--split must be auto, dev, or holdout";
  }
  return {
    sub: "mine",
    json: read.json,
    opts: {
      limit,
      split,
      ...(repo ? { repo } : {}),
      ...(since ? { since } : {}),
      ...(outFile ? { outFile } : {}),
    },
  };
}

function collectFlagValues(
  rest: readonly string[],
  allowed: ReadonlySet<string>,
): { readonly vals: Record<string, string>; readonly json: boolean } | string {
  const vals: Record<string, string> = {};
  let json = false;
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i] ?? "";
    if (flag === "--json") {
      json = true;
      continue;
    }
    if (!allowed.has(flag)) return `unknown option: ${flag}`;
    const value = rest[++i];
    if (value === undefined || value.startsWith("--")) return `${flag} needs a value`;
    vals[flag.slice(2)] = value;
  }
  return { vals, json };
}

const RUN_FLAGS = new Set([
  "--manifest",
  "--policy",
  "--split",
  "--limit",
  "--k",
  "--mode",
  "--out",
]);

function parseRunFlags(rest: readonly string[]): RunEvalFlags | string {
  const collected = collectFlagValues(rest, RUN_FLAGS);
  if (typeof collected === "string") return collected;
  const { vals, json } = collected;
  const limit = vals.limit ? parseBoundedInt(vals.limit, "--limit", 1, 100) : 10;
  if (typeof limit === "string") return limit;
  const k = vals.k ? parseBoundedInt(vals.k, "--k", 1, 10) : 1;
  if (typeof k === "string") return k;
  const split = vals.split ?? "all";
  if (split !== "all" && split !== "dev" && split !== "holdout") {
    return "--split must be all, dev, or holdout";
  }
  const mode = vals.mode ?? "head";
  if (mode !== "base" && mode !== "head") return "--mode must be base or head";
  if (!vals.manifest || !vals.policy) return "--manifest and --policy are required";
  return {
    sub: "run",
    json,
    opts: {
      manifestPath: vals.manifest,
      policy: vals.policy,
      split,
      limit,
      k,
      mode,
      ...(vals.out ? { outFile: vals.out } : {}),
    },
  };
}

function parseAuditFlags(rest: readonly string[]): AuditEvalFlags | string {
  const files: string[] = [];
  let demo = false;
  let json = false;
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i] ?? "";
    if (flag === "--json") {
      json = true;
    } else if (flag === "--demo") {
      demo = true;
    } else if (flag === "--files") {
      const val = rest[++i];
      if (!val || val.startsWith("--")) return "--files needs a comma-separated list";
      files.push(
        ...val
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      );
    } else return `unknown option: ${flag}`;
  }
  if (!demo && files.length === 0) return "--files or --demo is required";
  return { sub: "audit", json, opts: { files, demo } };
}

function parseMutateGatesFlags(rest: readonly string[]): MutateGatesFlags | string {
  let json = false;
  for (const flag of rest) {
    if (flag === "--json") json = true;
    else return `unknown option: ${flag}`;
  }
  return { sub: "mutate-gates", json };
}

function parseProbesFlags(rest: readonly string[]): ProbesEvalFlags | string {
  const parsed = parseAuditFlags(rest);
  if (typeof parsed === "string") return parsed;
  return {
    sub: "probes",
    files: parsed.opts.files,
    demo: Boolean(parsed.opts.demo),
    json: parsed.json,
  };
}

/** Parses CLI flags for `shipwright eval <score|ratchet|mine|run|audit|mutate-gates|probes>`. */
const OWN_PARSERS: Readonly<Record<string, (rest: readonly string[]) => ParsedEvalFlags | string>> =
  {
    mine: parseMineFlags,
    run: parseRunFlags,
    audit: parseAuditFlags,
    "mutate-gates": parseMutateGatesFlags,
    probes: parseProbesFlags,
  };

function parseScoreFlags(
  sub: string | undefined,
  rest: readonly string[],
): ParsedEvalFlags | string {
  const read = readPairs(rest, ["--k", "--results", "--incumbent", "--candidate"]);
  if (typeof read === "string") return read;
  const { json, values } = read;
  const k = values.k === undefined ? 3 : parseBoundedInt(values.k, "--k", 1, 10);
  if (typeof k === "string") return k;
  if (sub !== "score" && sub !== "ratchet") {
    return `expected score, ratchet, mine, run, audit, mutate-gates, or probes, got: ${sub ?? "nothing"}`;
  }
  const { k: _k, ...files } = values;
  const need = sub === "score" ? ["results"] : ["incumbent", "candidate"];
  const missing = need.find((n) => files[n] === undefined);
  return missing ? `--${missing} is required` : { sub, files, k, json };
}

export function parseEvalFlags(args: readonly string[]): ParsedEvalFlags | string {
  const [sub, ...rest] = args;
  const own = lookUp(OWN_PARSERS, sub ?? "");
  return own ? own(rest) : parseScoreFlags(sub, rest);
}

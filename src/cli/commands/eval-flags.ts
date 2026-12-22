import type {
  EvalAuditOptions,
  EvalRunOptions,
  HoldoutSplit,
  MineRepoOptions,
} from "../../contexts/quality";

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

function parseMineFlags(rest: readonly string[]): MineFlags | string {
  const vals: Record<string, string> = {};
  let limit = 20;
  let split: "auto" | HoldoutSplit = "auto";
  let json = false;
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i] ?? "";
    if (flag === "--json") {
      json = true;
      continue;
    }
    const value = rest[++i];
    if (value === undefined || value.startsWith("--")) return `${flag} needs a value`;
    if (flag === "--limit") {
      const n = parseBoundedInt(value, "--limit", 1, 100);
      if (typeof n === "string") return n;
      limit = n;
    } else if (flag === "--split") {
      if (value !== "auto" && value !== "dev" && value !== "holdout") {
        return "--split must be auto, dev, or holdout";
      }
      split = value;
    } else if (flag === "--repo" || flag === "--since" || flag === "--out") {
      vals[flag.slice(2)] = value;
    } else return `unknown option: ${flag}`;
  }
  const { repo, since, out: outFile } = vals;
  return {
    sub: "mine",
    json,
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
export function parseEvalFlags(args: readonly string[]): ParsedEvalFlags | string {
  const [sub, ...rest] = args;
  if (sub === "mine") return parseMineFlags(rest);
  if (sub === "run") return parseRunFlags(rest);
  if (sub === "audit") return parseAuditFlags(rest);
  if (sub === "mutate-gates") return parseMutateGatesFlags(rest);
  if (sub === "probes") return parseProbesFlags(rest);
  const files: Record<string, string> = {};
  let k = 3;
  let json = false;
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i] ?? "";
    if (flag === "--json") {
      json = true;
      continue;
    }
    const value = rest[++i];
    if (value === undefined || value.startsWith("--")) return `${flag} needs a value`;
    if (flag === "--k") {
      const n = parseBoundedInt(value, "--k", 1, 10);
      if (typeof n === "string") return n;
      k = n;
    } else if (["--results", "--incumbent", "--candidate"].includes(flag)) {
      files[flag.slice(2)] = value;
    } else return `unknown option: ${flag}`;
  }
  if (sub !== "score" && sub !== "ratchet") {
    return `expected score, ratchet, mine, run, audit, mutate-gates, or probes, got: ${sub ?? "nothing"}`;
  }
  const need = sub === "score" ? ["results"] : ["incumbent", "candidate"];
  const missing = need.find((n) => files[n] === undefined);
  return missing ? `--${missing} is required` : { sub, files, k, json };
}

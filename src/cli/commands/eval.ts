import {
  compareEval,
  type HoldoutSplit,
  type MineRepoOptions,
  mineRepoHoldout,
  type RatchetReport,
  summarizeEval,
} from "../../contexts/quality";
import type { Command, CommandContext } from "../command";
import { isHelpRequest, usageError } from "../shared";

const usage = `USAGE
  shipwright eval score --results FILE [--k N] [--json]
  shipwright eval ratchet --incumbent FILE --candidate FILE [--k N] [--json]
  shipwright eval mine [--repo OWNER/NAME] [--limit N] [--since DATE] [--split auto|dev|holdout] [--out FILE] [--json]

DESCRIPTION
  Scores eval runs, applies the paired ratchet rule (W2-13), or mines historical bug-fix commits
  and regression tests from local git history into a validated HoldoutManifest (W2-23, #8639).
  A results file is JSON:
    { "policy": "routing-v1",
      "runs": [ { "case": "c01", "pass": true, "costUsd": 0.42 }, ... ],
      "vetoes": { "fenceViolations": 0, "protectedPathTouched": false, "oracleTampering": false } }
  Every case needs at least k runs. pass^k is the unbiased estimate C(passes,k)/C(runs,k).

  ratchet accepts the candidate when it is non-inferior (losses - wins <= 0 and losses <= 1) and
  either superior (exact one-sided sign test, p <= 0.05) or cheaper (median paired cost ratio
  <= 0.9). A fence violation, a protected-path touch or oracle tampering rejects it outright.

OPTIONS
  --k N        Runs that must all pass, 1 to 10 (default 3)
  --limit N    Max holdout cases to mine (default 20, max 100)
  --since DATE Only scan commits since ISO/git date (e.g. 2026-01-01)
  --split S    Case split: auto (80/20 holdout/dev), dev, or holdout
  --out FILE   Write mined HoldoutManifest JSON to FILE
  --json       Print the full result as JSON

EXIT CODES
  0  scored, mined, or candidate accepted   3  candidate rejected
  1  could not read, mine, or score         2  usage error`;

type Flags = {
  readonly sub: "score" | "ratchet";
  readonly files: Record<string, string>;
  readonly k: number;
  readonly json: boolean;
};

type MineFlags = {
  readonly sub: "mine";
  readonly opts: MineRepoOptions;
  readonly json: boolean;
};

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
      const n = Number(value);
      if (!Number.isInteger(n) || n < 1 || n > 100) return "--limit must be 1 to 100";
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

function parseFlags(args: readonly string[]): Flags | MineFlags | string {
  const [sub, ...rest] = args;
  if (sub === "mine") return parseMineFlags(rest);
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
      if (!/^([1-9]|10)$/.test(value)) return "--k must be 1 to 10";
      k = Number(value);
    } else if (["--results", "--incumbent", "--candidate"].includes(flag)) {
      files[flag.slice(2)] = value;
    } else {
      return `unknown option: ${flag}`;
    }
  }
  if (sub !== "score" && sub !== "ratchet") {
    return `expected score, ratchet, or mine, got: ${sub ?? "nothing"}`;
  }
  const need = sub === "score" ? ["results"] : ["incumbent", "candidate"];
  const missing = need.find((n) => files[n] === undefined);
  if (missing) return `--${missing} is required`;
  return { sub, files, k, json };
}

async function readJson(ctx: CommandContext, path: string): Promise<unknown | Error> {
  const raw = await ctx.files().readText(path);
  if (!raw.ok) return new Error(`cannot read ${path}: ${raw.error.message}`);
  try {
    return JSON.parse(raw.value);
  } catch {
    return new Error(`${path} is not JSON`);
  }
}

function describe(r: RatchetReport): string {
  const v = r.verdict;
  const mark = v.accept ? "✓ accept" : "✗ reject";
  const cost = v.medianCostRatio === null ? "—" : v.medianCostRatio.toFixed(3);
  return [
    `${mark} ${r.candidate} over ${r.incumbent}: ${v.reason}`,
    `  cases ${v.cases} · wins ${v.wins} · losses ${v.losses} · ties ${v.ties}`,
    `  sign test p ${v.signTestP.toFixed(4)} · median cost ratio ${cost}`,
  ].join("\n");
}

async function runMine(flags: MineFlags, ctx: CommandContext): Promise<number> {
  const res = await mineRepoHoldout(ctx.workspace(), flags.opts);
  if (!res.ok) return fail(ctx, res.error);
  const r = res.value;
  if (flags.json) {
    ctx.io.out(JSON.stringify(r, null, 2));
    return 0;
  }
  const t = r.byTier;
  const outNote = flags.opts.outFile ? ` -> ${flags.opts.outFile}` : "";
  ctx.io.out(
    `Mined ${r.manifest.cases.length} holdout case(s) from ${r.scannedCommits} commits (${r.manifest.repo})${outNote}`,
  );
  ctx.io.out(
    `  splits: holdout=${r.bySplit.holdout}, dev=${r.bySplit.dev} · tiers: trivial=${t.trivial} small=${t.small} medium=${t.medium} large=${t.large}`,
  );
  return 0;
}

async function run(flags: Flags, ctx: CommandContext): Promise<number> {
  const { io } = ctx;
  const loaded: Record<string, unknown> = {};
  for (const [name, path] of Object.entries(flags.files)) {
    const value = await readJson(ctx, path);
    if (value instanceof Error) {
      io.err(`✗ eval: ${value.message}`);
      return 1;
    }
    loaded[name] = value;
  }
  if (flags.sub === "score") {
    const r = summarizeEval(loaded.results, flags.k);
    if (!r.ok) return fail(ctx, r.reason);
    const s = r.value;
    const line = `${s.policy}: pass^${s.k} ${(s.meanPassK * 100).toFixed(1)}% over ${s.cases.length} case(s), ${s.runs} run(s), $${s.totalCostUsd.toFixed(2)}`;
    io.out(flags.json ? JSON.stringify(s, null, 2) : line);
    return 0;
  }
  const r = compareEval(loaded.incumbent, loaded.candidate, flags.k);
  if (!r.ok) return fail(ctx, r.reason);
  io.out(flags.json ? JSON.stringify(r.value, null, 2) : describe(r.value));
  return r.value.verdict.accept ? 0 : 3;
}

function fail(ctx: CommandContext, reason: string): number {
  ctx.io.err(`✗ eval: ${reason}`);
  return 1;
}

export const evalCommand: Command = {
  name: "eval",
  aliases: [],
  summary:
    "Score eval runs (pass^k), apply the paired ratchet rule, or mine git-history holdout cases",
  usage,
  async run(args, ctx) {
    if (isHelpRequest(args, ["score", "ratchet", "mine"])) {
      ctx.io.out(usage);
      return 0;
    }
    const flags = parseFlags(args);
    if (typeof flags === "string") return usageError(ctx.io, usage, flags);
    return flags.sub === "mine" ? runMine(flags, ctx) : run(flags, ctx);
  },
};

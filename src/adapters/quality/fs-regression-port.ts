/** F5-compliant adapter for `shipwright regression` using NodeArtifactStore and Durability RunJournal. */

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { basename, join } from "node:path";
import { surveySources } from "../../contexts/platform";
import {
  type BaselineHistoryEntry,
  DEFAULT_THRESHOLDS,
  type RegressionMetrics,
  type RegressionPort,
  type RegressionThresholds,
} from "../../contexts/quality";
import type { Durability } from "../../shared/kernel/durability";
import { byCodeUnit } from "../../shared/kernel/order";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { resolvePaths } from "../paths";
import { trackedFiles } from "../platform/tracked-files";
import { NodeArtifactStore } from "../state/node-artifact-store";
import { appendStateEntry } from "../state/state-lease";

const REGRESSION_STREAM = "quality:regression";

function safeJsonParse<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export class FsRegressionPort implements RegressionPort {
  private readonly artifacts = new NodeArtifactStore();
  private readonly home: string;

  constructor(
    private readonly runner: ProcessRunner,
    private readonly durability: Durability,
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly cwd: () => string,
  ) {
    this.home = resolvePaths(env).home;
  }

  private baselinesDir(): string {
    return join(this.home, ".shipwright", "baselines");
  }

  private latestLink(): string {
    return join(this.baselinesDir(), "latest.json");
  }

  private thresholdsFile(): string {
    return join(this.home, ".shipwright", "regression-thresholds.json");
  }

  private eventsFile(): string {
    return join(this.home, ".shipwright", "events.jsonl");
  }

  private repoDir(): string {
    return this.env.REPO_DIR || this.cwd();
  }

  async ensureThresholds(defaultJson: string): Promise<void> {
    mkdirSync(this.baselinesDir(), { recursive: true });
    if (!existsSync(this.thresholdsFile())) {
      await this.artifacts.write(this.thresholdsFile(), defaultJson);
    }
  }

  async readThresholds(): Promise<RegressionThresholds> {
    const res = await this.artifacts.read(this.thresholdsFile());
    if (!res.ok) return DEFAULT_THRESHOLDS;
    const parsed = safeJsonParse<Partial<RegressionThresholds>>(res.value);
    return { ...DEFAULT_THRESHOLDS, ...(parsed ?? {}) };
  }

  private async collectTestCounts(): Promise<{ passed: number; failed: number }> {
    const resultsPath = join(this.repoDir(), ".claude", "pipeline-artifacts", "test-results.json");
    if (existsSync(resultsPath)) {
      const parsed = safeJsonParse<{ summary?: { passed?: number; failed?: number } }>(
        readFileSync(resultsPath, "utf8"),
      );
      const passed = Number(parsed?.summary?.passed ?? 0) || 0;
      const failed = Number(parsed?.summary?.failed ?? 0) || 0;
      if (passed + failed > 0) return { passed, failed };
    }
    return { passed: 0, failed: 0 };
  }

  private async collectSourceCounts() {
    const root = this.repoDir();
    const files = await trackedFiles(this.runner, root);
    if (!files.ok) throw new Error(`Nothing was measured: ${files.error.message}`);
    const { sources, lines, functions } = surveySources(files.value);
    const scripts = sources.filter((f) => f.path.endsWith(".sh"));
    const checks = scripts.map(({ path }) =>
      this.runner.run({ argv: ["bash", "-n", join(root, path)], timeoutMs: 5_000 }),
    );
    const syntaxErrors = (await Promise.all(checks)).filter((r) => r.exitCode !== 0).length;
    return { sources: sources.length, lines, functions, syntaxErrors };
  }

  async collectMetrics(): Promise<RegressionMetrics> {
    const now = new Date();
    const { passed, failed } = await this.collectTestCounts();
    const testCount = passed + failed;
    const passRate = testCount > 0 ? Math.round((passed / testCount) * 1000) / 10 : 0;
    const sc = await this.collectSourceCounts();
    return {
      timestamp: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
      epoch: Math.floor(now.getTime() / 1000),
      test_count: testCount,
      pass_count: passed,
      fail_count: failed,
      pass_rate: passRate,
      script_count: sc.sources,
      total_lines: sc.lines,
      function_count: sc.functions,
      syntax_errors: sc.syntaxErrors,
    };
  }

  async saveBaseline(fileName: string, jsonText: string): Promise<string> {
    const dir = this.baselinesDir();
    mkdirSync(dir, { recursive: true });
    const fullPath = join(dir, fileName);
    await this.artifacts.write(fullPath, jsonText);
    const link = this.latestLink();
    try {
      lstatSync(link);
      unlinkSync(link);
    } catch {
      /* link absent */
    }
    symlinkSync(fileName, link);
    return fullPath;
  }

  async readLatestBaseline(): Promise<RegressionMetrics | null> {
    const link = this.latestLink();
    if (!existsSync(link)) return null;
    try {
      const target = join(this.baselinesDir(), basename(readlinkSync(link)));
      const res = await this.artifacts.read(target);
      return res.ok ? safeJsonParse<RegressionMetrics>(res.value) : null;
    } catch {
      const res = await this.artifacts.read(link);
      return res.ok ? safeJsonParse<RegressionMetrics>(res.value) : null;
    }
  }

  async listHistory(limit: number): Promise<readonly BaselineHistoryEntry[]> {
    const dir = this.baselinesDir();
    if (!existsSync(dir)) return [];
    let latestName = "";
    try {
      latestName = basename(readlinkSync(this.latestLink()));
    } catch {
      /* no symlink */
    }
    const files = readdirSync(dir)
      .filter((f) => f.startsWith("baseline-") && f.endsWith(".json"))
      .sort(byCodeUnit)
      .reverse()
      .slice(0, limit);
    const out: BaselineHistoryEntry[] = [];
    for (const fileName of files) {
      const res = await this.artifacts.read(join(dir, fileName));
      const metrics = res.ok ? safeJsonParse<RegressionMetrics>(res.value) : null;
      if (metrics) out.push({ fileName, isLatest: fileName === latestName, metrics });
    }
    return out;
  }

  async emitRegressionEvent(
    type: string,
    ts: string,
    fields: Readonly<Record<string, string | number>>,
    lineText: string,
  ): Promise<void> {
    await appendStateEntry(this.durability, REGRESSION_STREAM, type, ts, fields);
    const prev = await this.artifacts.read(this.eventsFile());
    await this.artifacts.write(this.eventsFile(), `${prev.ok ? prev.value : ""}${lineText}`);
  }
}

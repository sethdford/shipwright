/**
 * Durable adapter for `shipwright testgen` and `shipwright oversight`.
 * Uses Durability journal + atomic NodeArtifactStore (100% F5-compliant).
 */
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  OversightConfig,
  OversightMember,
  OversightPort,
  OversightReviewRecord,
  TestgenPort,
} from "../../contexts/quality";
import type { Durability } from "../../shared/kernel/durability";
import { resolvePaths } from "../paths";
import { NodeArtifactStore } from "../state/node-artifact-store";
import { appendStateEntry } from "../state/state-lease";

const THRESHOLD_STREAM = "quality:testgen-threshold";
const OVERSIGHT_STREAM = "quality:oversight-reviews";

export class DurabilityQualityOpsPort implements TestgenPort, OversightPort {
  private readonly home: string;
  private readonly artifacts = new NodeArtifactStore();

  constructor(
    private readonly durability: Durability,
    env: Readonly<Record<string, string | undefined>>,
  ) {
    this.home = resolvePaths(env).home;
  }

  private oversightDir(): string {
    return join(this.home, ".shipwright", "oversight");
  }

  nowIso(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  nextReviewId(): string {
    return `rev-${randomUUID().slice(0, 8)}`;
  }

  async fileExists(path: string): Promise<boolean> {
    return existsSync(path);
  }

  async readText(path: string): Promise<string | null> {
    const res = await this.artifacts.read(path);
    return res.ok ? res.value : null;
  }

  async readSiblingTest(targetPath: string): Promise<string> {
    const candidates = [
      targetPath.replace(/\.sh$/, "-test.sh"),
      targetPath.replace(/\.ts$/, ".test.ts"),
    ];
    for (const c of candidates) {
      if (c !== targetPath && existsSync(c)) {
        try {
          return readFileSync(c, "utf8");
        } catch {
          // try next
        }
      }
    }
    return "";
  }

  async getThreshold(): Promise<number> {
    const res = await this.durability.journal.read(THRESHOLD_STREAM);
    if (!res.ok) throw new Error(res.error.message);
    if (res.value.length > 0) {
      const last = res.value[res.value.length - 1]?.data?.pct;
      if (typeof last === "number") return last;
    }
    return 70;
  }

  async setThreshold(pct: number): Promise<void> {
    await appendStateEntry(this.durability, THRESHOLD_STREAM, "threshold.set", this.nowIso(), {
      pct,
    });
  }

  async ensureMembersJson(defaultJson: string): Promise<readonly OversightMember[]> {
    const path = join(this.oversightDir(), "members.json");
    if (!existsSync(path)) await this.artifacts.write(path, defaultJson);
    try {
      return JSON.parse(readFileSync(path, "utf8")) as OversightMember[];
    } catch {
      return JSON.parse(defaultJson) as OversightMember[];
    }
  }

  async ensureConfigJson(defaultJson: string): Promise<OversightConfig> {
    const path = join(this.oversightDir(), "config.json");
    if (!existsSync(path)) await this.artifacts.write(path, defaultJson);
    try {
      return JSON.parse(readFileSync(path, "utf8")) as OversightConfig;
    } catch {
      return JSON.parse(defaultJson) as OversightConfig;
    }
  }

  async listReviews(): Promise<readonly OversightReviewRecord[]> {
    const dir = this.oversightDir();
    if (!existsSync(dir)) return [];
    const out: OversightReviewRecord[] = [];
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".json") || f === "config.json" || f === "members.json") continue;
      try {
        out.push(JSON.parse(readFileSync(join(dir, f), "utf8")) as OversightReviewRecord);
      } catch {
        // skip invalid file
      }
    }
    return out;
  }

  async saveReviewJson(id: string, jsonText: string, record: OversightReviewRecord): Promise<void> {
    const path = join(this.oversightDir(), `${id}.json`);
    await this.artifacts.write(path, jsonText);
    await appendStateEntry(
      this.durability,
      OVERSIGHT_STREAM,
      "review.submitted",
      this.nowIso(),
      record as unknown as Record<string, unknown>,
    );
  }
}

/** F5-compliant adapter for `shipwright evidence` using NodeArtifactStore and Durability RunJournal. */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type {
  CapturedArtifactInfo,
  EvidenceHttpRequest,
  EvidenceHttpResponse,
  EvidencePort,
  EvidenceShellResult,
} from "../../contexts/quality";
import type { Durability } from "../../shared/kernel/durability";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { ok } from "../../shared/kernel/result";
import { testEnv } from "../process/bash-command-runner";
import { BunProcessRunner } from "../process/bun-process-runner";
import { NodeArtifactStore } from "../state/node-artifact-store";
import { withStateLease } from "../state/state-lease";

const EVIDENCE_EVENTS_RUN = "quality:evidence:events";
const TEST_GATE_SCRIPT = join(
  import.meta.dir,
  "..",
  "..",
  "..",
  "scripts",
  "lib",
  "test-gate-exec.sh",
);

function parseCurlResponse(raw: string): EvidenceHttpResponse {
  const idx = raw.lastIndexOf("\n__SW_HTTP_STATUS__:");
  if (idx < 0) return { status: 0, body: raw, contentType: "" };
  const body = raw.slice(0, idx);
  const status = Number.parseInt(raw.slice(idx + "\n__SW_HTTP_STATUS__:".length).trim(), 10) || 0;
  return { status, body, contentType: "" };
}

export class FsEvidencePort implements EvidencePort {
  private readonly artifacts = new NodeArtifactStore();

  constructor(
    private readonly runner: ProcessRunner,
    private readonly durability: Durability,
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly cwd: () => string,
  ) {}

  nowIso(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  nowEpochSec(): number {
    return Math.floor(Date.now() / 1000);
  }

  defaultDashboardPort(): number {
    return 8767;
  }

  private repoDir(): string {
    return this.env.REPO_DIR || this.cwd();
  }

  private evidenceDir(): string {
    return join(this.repoDir(), ".claude", "evidence");
  }

  evidenceFilePath(name: string): string {
    return join(this.evidenceDir(), `${name}.json`);
  }

  manifestPath(): string {
    return join(this.evidenceDir(), "manifest.json");
  }

  async readPolicyText(): Promise<string | null> {
    const p = join(this.repoDir(), "config", "policy.json");
    return existsSync(p) ? readFileSync(p, "utf8") : null;
  }

  async readEvidenceText(relName: string): Promise<string | null> {
    const res = await this.artifacts.read(join(this.evidenceDir(), relName));
    return res.ok ? res.value : null;
  }

  async writeEvidenceText(relName: string, text: string): Promise<void> {
    await this.artifacts.write(join(this.evidenceDir(), relName), text);
  }

  async readRepoFile(relPath: string): Promise<string | null> {
    const full = isAbsolute(relPath) ? relPath : join(this.repoDir(), relPath);
    return existsSync(full) ? readFileSync(full, "utf8") : null;
  }

  /** Writes in place, so that the file keeps its mode (a mutated script stays executable). */
  async writeRepoFile(relPath: string, text: string): Promise<void> {
    writeFileSync(isAbsolute(relPath) ? relPath : join(this.repoDir(), relPath), text);
  }

  /** The command is a line from the project's own policy, such as `bun test`. */
  async runShellCommand(command: string, timeoutSec: number): Promise<EvidenceShellResult> {
    const startMs = Date.now();
    const argv = existsSync(TEST_GATE_SCRIPT)
      ? ["bash", TEST_GATE_SCRIPT, "bash", "-c", command]
      : ["bash", "-c", command];
    const res = await this.runner.run({
      argv,
      cwd: this.repoDir(),
      env: testEnv(this.env),
      timeoutMs: Math.max(1, timeoutSec) * 1000,
    });
    const elapsedSec = Math.floor((Date.now() - startMs) / 1000);
    const output = `${res.stdout}${res.stderr}`;
    return { exitCode: res.timedOut ? 124 : res.exitCode, output, elapsedSec };
  }

  async runHttpRequest(req: EvidenceHttpRequest): Promise<EvidenceHttpResponse> {
    const argv = [
      "curl",
      "-s",
      "-X",
      req.method,
      "--max-time",
      String(req.timeoutSec),
      "-w",
      "\n__SW_HTTP_STATUS__:%{http_code}",
    ];
    for (const [k, v] of Object.entries(req.headers ?? {})) {
      argv.push("-H", `${k}: ${v}`);
    }
    if (req.body && req.method !== "GET" && req.method !== "HEAD") {
      argv.push("-d", req.body);
    }
    argv.push(req.url);
    const res = await this.runner.run({ argv, timeoutMs: (req.timeoutSec + 5) * 1000 });
    if (res.exitCode !== 0 && !res.stdout) return { status: 0, body: "", contentType: "" };
    return parseCurlResponse(res.stdout);
  }

  async captureArtifactFile(
    artifactName: string,
    srcPath: string,
  ): Promise<CapturedArtifactInfo | null> {
    const fullSrc = isAbsolute(srcPath) ? srcPath : join(this.repoDir(), srcPath);
    if (!existsSync(fullSrc)) return null;
    const artifactsDir = join(this.evidenceDir(), "artifacts");
    mkdirSync(artifactsDir, { recursive: true });
    const destPath = join(artifactsDir, artifactName);
    copyFileSync(fullSrc, destPath);
    const sha256 = createHash("sha256").update(readFileSync(destPath)).digest("hex");
    return { destPath, sha256 };
  }

  async emitEvent(type: string, data: Readonly<Record<string, unknown>>): Promise<void> {
    await withStateLease(this.durability, EVIDENCE_EVENTS_RUN, async (fence) => {
      await this.durability.journal.append(fence, {
        at: this.nowIso(),
        type,
        data,
      });
      return ok(undefined);
    }).catch(() => {});
  }
}

export function buildEvidencePort(
  env: Readonly<Record<string, string | undefined>>,
  durability: Durability,
  cwd: () => string,
): FsEvidencePort {
  return new FsEvidencePort(new BunProcessRunner({ reapGroup: true }), durability, env, cwd);
}

import { describe, expect, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { createTestEnv } from "../../testing/test-env";
import { createRattleIpcBridge } from "./rattle-bridge";

interface FenceReq {
  readonly leaseEpoch: number;
  readonly writerEpoch: number;
}

interface FenceRes {
  readonly allowed: boolean;
}

function parseFenceRes(raw: unknown): FenceRes | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as { allowed?: unknown };
  return typeof obj.allowed === "boolean" ? { allowed: obj.allowed } : null;
}

describe("TypeScript <-> Rattle JSON-IPC bridge", () => {
  test("invokes Rattle sidecar binary over JSON stdin/stdout on x86-64 Linux", async () => {
    const env = await createTestEnv();
    try {
      const bin = join(env.root, "rattle-fence-check");
      writeFileSync(bin, "#!/bin/sh\necho '{\"allowed\":true}'\n");
      chmodSync(bin, 0o755);

      const runner: ProcessRunner = {
        async run(request) {
          expect(request.argv).toEqual([bin]);
          const req = JSON.parse(request.stdin ?? "{}") as FenceReq;
          return {
            exitCode: 0,
            stdout: JSON.stringify({ allowed: req.writerEpoch >= req.leaseEpoch }),
            stderr: "",
            timedOut: false,
          };
        },
      };

      const bridge = createRattleIpcBridge<FenceReq, FenceRes>(
        runner,
        { binaryPath: bin, platform: "linux", arch: "x64" },
        parseFenceRes,
        (req) => ({ allowed: req.writerEpoch >= req.leaseEpoch }),
      );
      const ok = await bridge.invoke({ leaseEpoch: 5, writerEpoch: 5 });
      expect(ok.engine).toBe("rattle-binary");
      expect(ok.value.allowed).toBe(true);

      const stale = await bridge.invoke({ leaseEpoch: 5, writerEpoch: 4 });
      expect(stale.engine).toBe("rattle-binary");
      expect(stale.value.allowed).toBe(false);
    } finally {
      await env.cleanup();
    }
  });

  test("falls back cleanly to pure TypeScript on macOS ARM64 or missing binary", async () => {
    const runner: ProcessRunner = {
      async run() {
        throw new Error("should not spawn on non-x86-64 Linux");
      },
    };
    const bridge = createRattleIpcBridge<FenceReq, FenceRes>(
      runner,
      { binaryPath: "/nonexistent/rattle-bin", platform: "darwin", arch: "arm64" },
      parseFenceRes,
      (req) => ({ allowed: req.writerEpoch >= req.leaseEpoch }),
    );
    const res = await bridge.invoke({ leaseEpoch: 3, writerEpoch: 3 });
    expect(res.engine).toBe("ts-fallback");
    expect(res.value.allowed).toBe(true);
    expect(res.fallbackReason).toContain("darwin/arm64");
  });
});

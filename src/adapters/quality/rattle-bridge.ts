/**
 * TypeScript <-> Rattle JSON-IPC Sidecar Bridge Adapter (F5 adapter).
 * Invokes a compiled x86-64 Linux Rattle binary via ProcessRunner over JSON stdin/stdout
 * with strict timeout and zero FFI/native-addon risk. Falls back cleanly to a pure
 * TypeScript / Z3 verifier on macOS, ARM64, or when the Rattle binary is absent.
 */

import { existsSync } from "node:fs";
import type { ProcessRunner } from "../../shared/kernel/ports";

export interface RattleIpcOptions {
  readonly binaryPath: string;
  readonly timeoutMs?: number;
  readonly platform?: string;
  readonly arch?: string;
}

export interface RattleIpcResult<TOut> {
  readonly engine: "rattle-binary" | "ts-fallback";
  readonly value: TOut;
  readonly fallbackReason?: string;
}

export interface RattleIpcBridge<TIn, TOut> {
  invoke(input: TIn): Promise<RattleIpcResult<TOut>>;
}

function canRunRattleBinary(opts: RattleIpcOptions): string | null {
  const platform = opts.platform ?? process.platform;
  const arch = opts.arch ?? process.arch;
  if (platform !== "linux" || arch !== "x64") {
    return `Rattle binaries require x86-64 Linux (current: ${platform}/${arch})`;
  }
  if (!existsSync(opts.binaryPath)) {
    return `Rattle sidecar binary not found at ${opts.binaryPath}`;
  }
  return null;
}

export function createRattleIpcBridge<TIn, TOut>(
  runner: ProcessRunner,
  opts: RattleIpcOptions,
  parseOutput: (raw: unknown) => TOut | null,
  fallback: (input: TIn) => TOut | Promise<TOut>,
): RattleIpcBridge<TIn, TOut> {
  return {
    async invoke(input: TIn): Promise<RattleIpcResult<TOut>> {
      const skipReason = canRunRattleBinary(opts);
      if (skipReason) {
        return { engine: "ts-fallback", value: await fallback(input), fallbackReason: skipReason };
      }
      const res = await runner.run({
        argv: [opts.binaryPath],
        stdin: `${JSON.stringify(input)}\n`,
        timeoutMs: opts.timeoutMs ?? 5_000,
      });
      if (res.timedOut || res.exitCode !== 0) {
        return {
          engine: "ts-fallback",
          value: await fallback(input),
          fallbackReason: res.timedOut
            ? "Rattle binary timed out"
            : `Rattle binary exited ${res.exitCode}: ${res.stderr.trim() || "error"}`,
        };
      }
      try {
        const parsed = parseOutput(JSON.parse(res.stdout.trim()));
        if (parsed !== null) return { engine: "rattle-binary", value: parsed };
      } catch {
        /* fall through to safe TS fallback */
      }
      return {
        engine: "ts-fallback",
        value: await fallback(input),
        fallbackReason: "Rattle binary emitted invalid JSON response",
      };
    },
  };
}

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ProcessRequest, ProcessResult } from "../shared/kernel/ports";
import { createInMemoryDurability } from "./in-memory-durability";
import { createTestEnv, type TestEnv } from "./test-env";

type Answer = (request: ProcessRequest) => Partial<ProcessResult>;

/** A HOME of its own, a durability in memory, and programs that answer what the test says. */
export function adapterWorld(answer: Answer = () => ({})) {
  const env: TestEnv = createTestEnv();
  const ran: ProcessRequest[] = [];
  const state = { answer };
  return {
    env,
    ran,
    state,
    durability: createInMemoryDurability(() => 0),
    runner: {
      run: async (request: ProcessRequest): Promise<ProcessResult> => {
        ran.push(request);
        return { exitCode: 0, stdout: "", stderr: "", timedOut: false, ...state.answer(request) };
      },
    },
    /** What was started, one line for each program. */
    typed: () => ran.map(({ argv }) => argv.join(" ")),
    path: (...parts: readonly string[]) => join(env.root, ...parts),
    /** Writes a file below the root of the test, with its folders. */
    file(path: string, text: string, mode = 0o644): string {
      const full = join(env.root, path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text, { mode });
      return full;
    },
  };
}

export type AdapterWorld = ReturnType<typeof adapterWorld>;

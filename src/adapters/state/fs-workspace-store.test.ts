import { expect, test } from "bun:test";
import { join } from "node:path";
import { createTestEnv } from "../../testing/test-env";

test("rows that several processes add at the same time all stay", async () => {
  const env = createTestEnv();
  try {
    const file = join(env.home, "log", "rows.jsonl");
    const script = `
      import { appendFileSync } from "node:fs";
      import { FsWorkspaceStore } from ${JSON.stringify(join(import.meta.dir, "fs-workspace-store.ts"))};
      const ws = new FsWorkspaceStore({ run: async () => { throw new Error("unused"); } }, { HOME: process.argv.at(-2) }, "/");
      for (let i = 0; i < 50; i++) await ws.appendText(process.argv.at(-1), JSON.stringify({ i }) + "\\n");
    `;
    const started = Array.from({ length: 4 }, () =>
      Bun.spawn([process.execPath, "-e", script, env.home, file], {
        env: { HOME: env.home },
        stdout: "ignore",
        stderr: "pipe",
      }),
    );
    expect(await Promise.all(started.map((p) => p.exited))).toEqual([0, 0, 0, 0]);
    const rows = (await Bun.file(file).text()).trim().split("\n");
    expect(rows).toHaveLength(200);
    expect(rows.every((row) => typeof JSON.parse(row).i === "number")).toBe(true);
  } finally {
    await env.cleanup();
  }
});

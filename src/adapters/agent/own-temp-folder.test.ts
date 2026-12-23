import { expect, test } from "bun:test";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withOwnTempFolder } from "./own-temp-folder";

test("agents at the same time have folders of their own, and one's end leaves the other's files", async () => {
  const slowMayEnd = Promise.withResolvers<void>();
  const slow = withOwnTempFolder(async (folder) => {
    const settings = join(folder, "settings.json");
    writeFileSync(settings, "{}");
    await slowMayEnd.promise;
    return { folder, kept: existsSync(settings) };
  });
  const fast = await withOwnTempFolder(async (folder) => {
    writeFileSync(join(folder, "settings.json"), "{}");
    return { folder, mode: statSync(folder).mode & 0o777 };
  });
  expect(fast.mode).toBe(0o700);
  expect(existsSync(fast.folder)).toBe(false);

  slowMayEnd.resolve();
  const { folder, kept } = await slow;
  expect(kept).toBe(true);
  expect(folder).not.toBe(fast.folder);
  expect(existsSync(folder)).toBe(false);
});

test("the folder goes away when the agent fails, and the failure stays", async () => {
  let used = "";
  const failing = withOwnTempFolder(async (folder) => {
    used = folder;
    throw new Error("agent died");
  });
  await expect(failing).rejects.toThrow("agent died");
  expect(existsSync(used)).toBe(false);
});

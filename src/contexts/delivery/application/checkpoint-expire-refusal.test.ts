import { expect, test } from "bun:test";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import { runCheckpoint } from "./checkpoint";

// Quoted, because the bare 0 is also in the fixed text "a number above 0".
test.each([[["--hours", "0"]], [["--hours=0"]]])("expire %j names the refused 0", async (args) => {
  const fake = fakeWorkspace({ files: {} });
  expect(await runCheckpoint(["expire", ...args], fake.ws, fake.io, 0)).not.toBe(0);
  expect(fake.errors()).toContain('"0"');
});

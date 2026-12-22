import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { unusedSettings } from "../../contexts/delivery";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { FsPipelineTemplateLoader } from "./fs-template-loader";
import { httpStatus } from "./http-status";

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

/** Promised by the templates and not built yet: a run warns about each. Only ever remove from here. */
const NOT_BUILT = [
  "compound_quality.adversarial",
  "compound_quality.max_cycles",
  "merge.auto_merge",
];

test("the shipped templates set only what the pipeline uses", async () => {
  env = createTestEnv();
  const shipped = join(import.meta.dir, "../../../templates/pipelines");
  const listed = await new FsPipelineTemplateLoader({ HOME: env.home }, shipped).list(env.home);
  if (!listed.ok) throw new Error(listed.error.message);
  expect(listed.value.length).toBe(9);
  const unused = new Set(listed.value.flatMap(unusedSettings));
  expect([...unused].filter((s) => !NOT_BUILT.includes(s))).toEqual([]);
  expect(NOT_BUILT.filter((s) => !unused.has(s))).toEqual([]);
});

test("httpStatus gives the last status after redirects, and null when nothing answers", async () => {
  const server = Bun.serve({
    port: 0,
    fetch: (req) =>
      new URL(req.url).pathname === "/old"
        ? Response.redirect("/new", 302)
        : new Response("x", { status: 503 }),
  });
  expect(await httpStatus(`http://127.0.0.1:${server.port}/old`)).toBe(503);
  await server.stop(true);
  expect(await httpStatus(`http://127.0.0.1:${server.port}/`)).toBeNull();
});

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

test("the shipped templates set only what the pipeline uses", async () => {
  env = createTestEnv();
  const shipped = join(import.meta.dir, "../../../templates/pipelines");
  const listed = await new FsPipelineTemplateLoader({ HOME: env.home }, shipped).list(env.home);
  if (!listed.ok) throw new Error(listed.error.message);
  expect(listed.value.length).toBe(10);
  expect(listed.value.flatMap(unusedSettings)).toEqual([]);
  // Nothing is pushed that no reviewer approved: without that stage a run always ends at `pr`.
  const on = (id: string) =>
    listed.value.filter((t) => t.stages.some((s) => s.id === id && s.enabled)).map((t) => t.name);
  expect(on("review")).toEqual(on("pr"));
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

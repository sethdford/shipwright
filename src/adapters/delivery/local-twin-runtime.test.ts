import { expect, test } from "bun:test";
import {
  applyChaosPreset,
  DEFAULT_TWIN_MANIFEST,
  evaluateReplayOutcomes,
  type TwinManifest,
} from "../../contexts/delivery";
import { LocalTwinRuntime } from "./local-twin-runtime";

async function replay(manifest: TwinManifest, env: Record<string, string> = {}) {
  const { outcomes, postgresReachable } = await new LocalTwinRuntime(env).executeReplay(manifest);
  return evaluateReplayOutcomes(manifest, outcomes, postgresReachable);
}

test("every step is really asked over HTTP, without faults when none are set", async () => {
  expect(await replay(DEFAULT_TWIN_MANIFEST)).toMatchObject({
    totalRequests: 5,
    passedRequests: 5,
    chaosFaultsInjected: 0,
    sloPassed: true,
  });
});

test.each([
  [1, 5, 1],
  [0.5, 10, 1],
  [0.25, 20, 1],
  [0, 5, 0],
])(
  "a chaos rate of %p is the share of requests that get the fault",
  async (rate, total, faults) => {
    const report = await replay(applyChaosPreset(DEFAULT_TWIN_MANIFEST, rate));
    expect(report.totalRequests).toBe(total);
    expect(report.chaosFaultsInjected).toBe(faults);
    const slow = report.outcomes.filter((o) => o.faultInjected);
    expect(slow.every((o) => o.path === "/webhooks/ci" && o.latencyMs >= 20)).toBe(true);
  },
);

test("a server that is down counts as an error, unless the step may recover", async () => {
  const down = (targetPath: string) =>
    applyChaosPreset(DEFAULT_TWIN_MANIFEST, 1, [{ targetPath, fault: "http-503" }]);
  expect(await replay(down("/webhooks/ci"))).toMatchObject({ errorRatePct: 0 });
  const lost = await replay(down("/api/v3/health"));
  expect(lost).toMatchObject({ errorRatePct: 20, chaosFaultsInjected: 1 });
  expect(lost.outcomes[0]).toMatchObject({ status: 503, passed: false });
});

test("a step that no service answers fails", async () => {
  const step = { id: "x", method: "GET", path: "/none", expectStatus: 200 } as const;
  const report = await replay({ ...DEFAULT_TWIN_MANIFEST, replay: [step] });
  expect(report).toMatchObject({ sloPassed: false });
  expect(report.outcomes[0]?.status).toBe(404);
});

test("says whether the database that is set answers", async () => {
  const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const at = (port: number) => ({ SHIPWRIGHT_DATABASE_URL: `postgres://127.0.0.1:${port}/db` });
  expect((await replay(DEFAULT_TWIN_MANIFEST, at(server.port))).postgresReachable).toBe(true);
  server.stop(true);
  expect((await replay(DEFAULT_TWIN_MANIFEST, at(server.port))).postgresReachable).toBe(false);
});

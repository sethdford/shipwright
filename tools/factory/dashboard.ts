/** A scenario's own dashboard, which runs beside the daemon as `shipwright dashboard start` does. */
import { createServer } from "node:net";
import { join } from "node:path";
import { SHIPWRIGHT, type World } from "./world";

function freePort(): Promise<number> {
  return new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => done(typeof address === "object" && address ? address.port : 0));
    });
  });
}

/** What a shipwright command prints. */
export async function printed(w: World, ...args: string[]): Promise<string> {
  return (await new Response(w.shipwright(...args).stdout).text()).trim();
}

export async function until(holds: () => Promise<boolean> | boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await holds()) return true;
    await Bun.sleep(200);
  }
  return false;
}

async function ready(w: World, base: string): Promise<readonly string[]> {
  const up = () =>
    fetch(`${base}/api/health`).then(
      (r) => r.ok,
      () => false,
    );
  if (!(await until(up, 30_000))) return ["the dashboard did not start"];
  const polled = async () => /Last poll:? +\d{4}/i.test(await printed(w, "daemon", "status"));
  return (await until(polled, 30_000)) ? [] : ["the daemon never looked at GitHub"];
}

/** Lets `act` use a dashboard, which stays until the scenario is `over`. */
export async function withDashboard(
  w: World,
  over: () => boolean,
  act: (base: string) => Promise<readonly string[]>,
): Promise<readonly string[]> {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const server = join(SHIPWRIGHT, "dashboard", "server.ts");
  const dashboard = w.command(["bun", server, String(port)], w.work);
  try {
    const down = await ready(w, base);
    const problems = down.length > 0 ? down : await act(base);
    while (problems.length === 0 && !over()) await Bun.sleep(500);
    return problems;
  } finally {
    dashboard.kill();
    await dashboard.exited;
  }
}

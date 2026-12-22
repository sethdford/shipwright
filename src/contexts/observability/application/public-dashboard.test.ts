import { describe, expect, test } from "bun:test";
import type { RunEvent } from "../../../shared/kernel/run-history";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import { runPublicDashboard } from "./public-dashboard";

const at = (s: number) => `2026-12-22T10:00:0${s}Z`;
const run = { ts_epoch: 0, run_id: "r1", issue: 7 };
const EVENTS: readonly RunEvent[] = [
  { ...run, ts: at(0), type: "pipeline.started", goal: "<b>Secret</b> plan" },
  { ...run, ts: at(1), type: "stage.completed", stage: "build", result: "success" },
  { ...run, ts: at(2), type: "pipeline.completed", result: "success" },
];
const LINKS = "/home/.shipwright/public-dashboard-links.json";

function setup() {
  const world = fakeWorkspace({ events: EVENTS });
  return { ...world, run: (...args: string[]) => runPublicDashboard(args, world.ws, world.io) };
}

describe("shipwright public-dashboard", () => {
  test("exports the last runs, and by default nothing about their goals", async () => {
    const { run, files } = setup();
    expect(await run("export", "/out.html", "Our <runs>")).toBe(0);
    const page = files.get("/out.html") ?? "";
    expect(page).toContain("<h1>Our &lt;runs&gt;</h1>");
    expect(page).toContain("1 runs: 1 succeeded, 0 failed");
    expect(page).toMatch(/<td>#7<\/td><td>success<\/td><td>build<\/td>/);
    expect(page).not.toContain("Secret");
  });

  test("shows as much as the privacy setting allows", async () => {
    const { run, files, errors } = setup();
    await run("config", "privacy", "public");
    await run("export", "/open.html");
    expect(files.get("/open.html")).toContain("&lt;b&gt;Secret&lt;/b&gt; plan");
    await run("config", "privacy", "anonymized");
    await run("export", "/anon.html");
    expect(files.get("/anon.html")).not.toContain("#7");
    expect(await run("config", "privacy", "none")).toBe(1);
    expect(errors()).toBe("privacy is one of stages_only, anonymized, public");
  });

  test("shares a page behind a link until it is revoked", async () => {
    const { run, files, output, errors } = setup();
    expect(await run("share", "Runs")).toBe(0);
    const token = /token (\w{32})/.exec(output())?.[1] ?? "";
    const file = `/home/.shipwright/public-dashboard/${token}.html`;
    expect(files.get(file)).toContain("<h1>Runs</h1>");
    await run("list");
    expect(output()).toContain(token);
    await run("embed", token);
    expect(output()).toBe(`http://localhost:8767/public-dashboard/${token}`);
    await run("config", "domain", "ci.example.com");
    output();
    await run("embed", token, "iframe");
    expect(output()).toContain(`<iframe src="https://ci.example.com/public-dashboard/${token}"`);
    await run("embed", token, "markdown");
    expect(output()).toStartWith("[Pipeline status](https://");
    expect(await run("revoke", token)).toBe(0);
    expect(files.has(file)).toBe(false);
    expect(await run("revoke", token)).toBe(1);
    expect(await run("embed", token)).toBe(1);
    expect(errors()).toBe(`No share link: ${token}\nNo active share link: ${token}`);
  });

  test("ended links are not shown, and cleanup removes them", async () => {
    const { run, files, output } = setup();
    await run("cleanup");
    expect(output()).toBe("No expired links found.");
    files.set(LINKS, JSON.stringify([{ token: "old", expires_at: 1 }]));
    await run("list");
    expect(output()).toContain("(none)");
    expect(await run("embed", "old")).toBe(1);
    await run("cleanup");
    expect(output()).toBe("Removed 1 expired link(s).");
    expect(JSON.parse(files.get(LINKS) ?? "")).toEqual([]);
  });

  test("refuses what it can't use", async () => {
    const { run, output, errors } = setup();
    for (const bad of [
      ["config", "color"],
      ["config", "domain"],
      ["config", "domain", "https://x.com/"],
      ["config", "expiry", "soon"],
      ["embed"],
      ["revoke"],
      ["dance"],
    ]) {
      expect(await run(...bad)).toBe(1);
      expect(errors()).not.toBe("");
    }
    await run("config", "expiry", "2");
    output();
    await run("config");
    expect(JSON.parse(output())).toMatchObject({ expiry_hours: 2, privacy: "stages_only" });
    expect(await run()).toBe(0);
  });
});

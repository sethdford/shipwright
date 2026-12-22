// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serveSharedPage } from "./shared-page";

const [ACTIVE, ENDED, REVOKED] = ["a", "b", "c"].map((c) => c.repeat(32));
const home = mkdtempSync(join(tmpdir(), "sw-shared-page-"));
const now = Math.floor(Date.now() / 1000);

beforeAll(() => {
  const dir = join(home, ".shipwright", "public-dashboard");
  mkdirSync(dir, { recursive: true });
  for (const token of [ACTIVE, ENDED, REVOKED]) writeFileSync(join(dir, `${token}.html`), "<h1>Runs</h1>");
  const links = [
    { token: ACTIVE, expires_at: now + 60 },
    { token: ENDED, expires_at: now - 60 },
  ];
  writeFileSync(join(home, ".shipwright", "public-dashboard-links.json"), JSON.stringify(links));
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

const get = (path: string, method = "GET") => serveSharedPage(home, method, path);

describe("shared pages", () => {
  it("shows the page of an active link, also inside another site, without scripts", async () => {
    const res = get(`/public-dashboard/${ACTIVE}`);
    expect(res?.status).toBe(200);
    expect(await res?.text()).toBe("<h1>Runs</h1>");
    const policy = res?.headers.get("content-security-policy") ?? "";
    expect(policy).toContain("frame-ancestors *");
    expect(policy).toContain("default-src 'none'");
    expect(policy).not.toContain("script-src");
  });

  it("answers the same for ended, revoked, unknown and malformed links", async () => {
    const texts = [ENDED, REVOKED, "d".repeat(32), "..%2F..%2Fsessions.json", `${ACTIVE}/x`].map(async (token) => {
      const res = get(`/public-dashboard/${token}`);
      expect(res?.status).toBe(404);
      return res?.text();
    });
    expect(new Set(await Promise.all(texts)).size).toBe(1);
  });

  it("leaves other addresses and methods to other routes", () => {
    expect(get("/api/status")).toBeNull();
    expect(get(`/public-dashboard/${ACTIVE}`, "POST")).toBeNull();
  });

  it("shows nothing when no link was ever made", () => {
    expect(serveSharedPage(join(home, "nobody"), "GET", `/public-dashboard/${ACTIVE}`)?.status).toBe(404);
  });
});

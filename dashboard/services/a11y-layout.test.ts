// @vitest-environment node
// WCAG 2.1 AA accessibility, responsive reflow, keyboard navigation, and performance
// budget verification across the live Dashboard and built Website (#8704).
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { type AddressInfo, createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const CHROME_CANDIDATES = [
  process.env.SHIPWRIGHT_PROOF_CHROMIUM,
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter((p): p is string => Boolean(p));

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

interface A11yAuditReport {
  readonly lang: string;
  readonly title: string;
  readonly hasNavOrHeader: boolean;
  readonly hasMainOrBodyHeading: boolean;
  readonly h1Count: number;
  readonly imagesMissingAlt: number;
  readonly buttonsMissingName: number;
  readonly linksMissingName: number;
  readonly positiveTabIndexCount: number;
  readonly horizontalOverflowPx: number;
  readonly domContentLoadedMs: number;
}

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = createNetServer();
    s.once("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => res(p));
    });
  });
}

async function launchBrowser(): Promise<import("playwright-core").Browser | null> {
  try {
    const pw = await import("playwright-core");
    const sys = CHROME_CANDIDATES.find((p) => existsSync(p));
    return sys
      ? await pw.chromium.launch({ headless: true, executablePath: sys })
      : await pw.chromium.launch({ headless: true });
  } catch {
    return null;
  }
}

async function runPageA11yAudit(page: import("playwright-core").Page): Promise<A11yAuditReport> {
  return (await page.evaluate(() => {
    const isVisible = (el: Element): boolean => {
      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const accessibleName = (el: Element): string => {
      const aria = el.getAttribute("aria-label") || el.getAttribute("title") || "";
      if (aria.trim()) return aria.trim();
      const labelledBy = el.getAttribute("aria-labelledby");
      if (labelledBy) {
        const ref = document.getElementById(labelledBy);
        if (ref?.textContent?.trim()) return ref.textContent.trim();
      }
      return (el.textContent || "").trim();
    };
    const imgs = [...document.querySelectorAll("img")].filter(isVisible);
    const imagesMissingAlt = imgs.filter((i) => !i.hasAttribute("alt")).length;
    const buttons = [...document.querySelectorAll("button")].filter(isVisible);
    const buttonsMissingName = buttons.filter((b) => !accessibleName(b)).length;
    const links = [...document.querySelectorAll("a[href]")].filter(isVisible);
    const linksMissingName = links.filter((a) => !accessibleName(a)).length;
    const positiveTabIndexCount = [...document.querySelectorAll("[tabindex]")].filter(
      (el) => Number(el.getAttribute("tabindex") || "0") > 0,
    ).length;
    const navTiming = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    return {
      lang: document.documentElement.getAttribute("lang") || "",
      title: document.title.trim(),
      hasNavOrHeader: Boolean(document.querySelector("nav, header, [role='navigation'], [role='tablist']")),
      hasMainOrBodyHeading: Boolean(document.querySelector("main, [role='main'], h1")),
      h1Count: [...document.querySelectorAll("h1")].filter(isVisible).length,
      imagesMissingAlt,
      buttonsMissingName,
      linksMissingName,
      positiveTabIndexCount,
      horizontalOverflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
      domContentLoadedMs: Math.round(navTiming?.domContentLoadedEventEnd ?? 0),
    };
  })) as A11yAuditReport;
}

describe("Web T7: WCAG 2.1 AA Accessibility, Reflow & Performance Gate (#8704)", () => {
  const repoRoot = resolve(__dirname, "..", "..");
  let homeDir: string;
  let dashProc: ChildProcess | undefined;
  let dashUrl: string;
  let siteServer: Server | undefined;
  let siteUrl: string;
  let hasBuiltDist = false;
  let browser: import("playwright-core").Browser | null = null;

  beforeAll(async () => {
    browser = await launchBrowser();
    if (!browser) return;
    homeDir = mkdtempSync(join(tmpdir(), "sw-a11y-"));
    mkdirSync(join(homeDir, ".shipwright"), { recursive: true });
    const dashPort = await freePort();
    dashUrl = `http://127.0.0.1:${dashPort}`;
    dashProc = spawn("bun", [join(repoRoot, "dashboard", "server.ts")], {
      cwd: repoRoot,
      env: { ...process.env, HOME: homeDir, SHIPWRIGHT_DASHBOARD_PORT: String(dashPort) },
      stdio: "ignore",
    });
    for (let i = 0; i < 60; i++) {
      try {
        if ((await fetch(`${dashUrl}/api/health`)).ok) break;
      } catch {
        // wait until listening
      }
      await new Promise((r) => setTimeout(r, 100));
    }

    const distDir = join(repoRoot, "website", "dist");
    hasBuiltDist = existsSync(join(distDir, "index.html"));
    const siteRoot = distDir;
    const sitePort = await freePort();
    siteUrl = `http://127.0.0.1:${sitePort}/shipwright/`;
    siteServer = createHttpServer((req, res) => {
      const raw = (req.url || "/").split("?")[0] ?? "/";
      let rel = raw.startsWith("/shipwright/") ? raw.slice("/shipwright/".length) : raw.replace(/^\/+/, "");
      if (!rel || rel.endsWith("/")) rel += "index.html";
      let file = join(siteRoot, rel);
      if (!existsSync(file) && existsSync(join(siteRoot, rel, "index.html"))) file = join(siteRoot, rel, "index.html");
      if (!existsSync(file)) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      res.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream" });
      res.end(readFileSync(file));
    });
    await new Promise<void>((r) => siteServer?.listen(sitePort, "127.0.0.1", () => r()));
  }, 30000);

  afterAll(async () => {
    if (browser) await browser.close();
    if (dashProc) dashProc.kill("SIGTERM");
    if (siteServer) siteServer.close();
    if (homeDir) rmSync(homeDir, { recursive: true, force: true });
  });

  it("enforces WCAG landmarks, accessible names, keyboard focus, reflow, and load budget on Dashboard", async () => {
    if (!browser) return;
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(dashUrl, { waitUntil: "networkidle" });
    const desktop = await runPageA11yAudit(page);
    expect(desktop.lang.length).toBeGreaterThanOrEqual(2);
    expect(desktop.title.length).toBeGreaterThan(0);
    expect(desktop.hasNavOrHeader).toBe(true);
    expect(desktop.imagesMissingAlt).toBe(0);
    expect(desktop.buttonsMissingName).toBe(0);
    expect(desktop.linksMissingName).toBe(0);
    expect(desktop.positiveTabIndexCount).toBe(0);
    expect(desktop.horizontalOverflowPx).toBeLessThanOrEqual(4);
    expect(desktop.domContentLoadedMs).toBeLessThan(2500);

    await page.keyboard.press("Tab");
    const activeTag = await page.evaluate(() => document.activeElement?.tagName || "");
    expect(activeTag).not.toBe("BODY");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    const mobile = await runPageA11yAudit(page);
    expect(mobile.horizontalOverflowPx).toBeLessThanOrEqual(4);
    await ctx.close();
  }, 25000);

  it("enforces WCAG accessibility, mobile nav visibility, reflow, and performance on Website & v6 guides", async (t) => {
    // Astro builds the landing page, so this needs website/dist. website-check.yml builds it.
    if (!hasBuiltDist) return t.skip();
    if (!browser) return;
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const urls = [siteUrl, `${siteUrl}guides/formal-verification/`, `${siteUrl}guides/v6-safeguards/`];
    for (const target of urls) {
      await page.goto(target, { waitUntil: "networkidle" });
      const report = await runPageA11yAudit(page);
      expect(report.lang.length, target).toBeGreaterThanOrEqual(2);
      expect(report.title.length, target).toBeGreaterThan(0);
      expect(report.hasNavOrHeader, target).toBe(true);
      expect(report.h1Count, target).toBeGreaterThanOrEqual(1);
      expect(report.imagesMissingAlt, target).toBe(0);
      expect(report.positiveTabIndexCount, target).toBe(0);
      expect(report.horizontalOverflowPx, target).toBeLessThanOrEqual(4);
      expect(report.domContentLoadedMs, target).toBeLessThan(2500);
    }

    await page.goto(siteUrl, { waitUntil: "networkidle" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    const mobileReport = await runPageA11yAudit(page);
    expect(mobileReport.horizontalOverflowPx).toBeLessThanOrEqual(4);
    const docsVisible = await page.locator("nav a", { hasText: "Docs" }).first().isVisible();
    expect(docsVisible).toBe(true);
    await ctx.close();
  }, 25000);
});

/** Static file server for dashboard/public/. */
import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import { htmlSecurityHeaders } from "./security-headers.js";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
};

export function serveStaticFile(publicDir: string, pathname: string): Response | null {
  const filePath =
    pathname === "/" || pathname === "/index.html"
      ? join(publicDir, "index.html")
      : join(publicDir, pathname);

  if (!filePath.startsWith(publicDir)) {
    return new Response("Forbidden", { status: 403 });
  }
  if (!existsSync(filePath)) return null;

  const ext = extname(filePath);
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  return new Response(Bun.file(filePath), {
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "no-cache",
      ...(ext === ".html" ? htmlSecurityHeaders() : {}),
    },
  });
}

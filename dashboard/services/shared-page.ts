/** Pages that `shipwright public-dashboard share` made: anyone who has the link sees them until it ends. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sharedPageHeaders } from "./security-headers.js";

const ROUTE = /^\/public-dashboard\/([0-9a-f]{32})$/;
const NOT_FOUND = "This link does not exist or has ended.";

function isActive(home: string, token: string): boolean {
  try {
    const file = join(home, ".shipwright", "public-dashboard-links.json");
    const links: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!Array.isArray(links)) return false;
    const link = links.find((l) => l?.token === token);
    return Number(link?.expires_at) > Date.now() / 1000;
  } catch {
    return false;
  }
}

/** `null` for every other address. An unknown, ended or revoked link looks the same from outside. */
export function serveSharedPage(home: string, method: string, pathname: string): Response | null {
  if (!pathname.startsWith("/public-dashboard/") || method !== "GET") return null;
  const token = ROUTE.exec(pathname)?.[1];
  if (!token || !isActive(home, token)) return new Response(NOT_FOUND, { status: 404 });
  try {
    const page = readFileSync(join(home, ".shipwright", "public-dashboard", `${token}.html`), "utf8");
    return new Response(page, { headers: sharedPageHeaders() });
  } catch {
    return new Response(NOT_FOUND, { status: 404 });
  }
}

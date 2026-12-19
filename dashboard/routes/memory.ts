import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CORS_HEADERS } from "../middleware/constants.js";
import type { DaemonEvent } from "../types/index.js";

export interface MemoryRouteDeps {
  memoryDir: string;
  readMemoryFiles: (filename: string) => unknown[];
  readEvents: () => DaemonEvent[];
}

function jsonRes(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

function handleFailurePatterns(deps: MemoryRouteDeps): Response {
  const allPatterns = deps.readMemoryFiles("failures.json") as Array<Record<string, unknown>>;
  const freqMap: Record<string, { pattern: string; frequency: number; rootCause: string; root_cause: string; fix: string }> = {};
  for (const p of allPatterns) {
    const key = (p.pattern as string) || (p.error as string) || "unknown";
    if (!freqMap[key]) {
      const rc = (p.root_cause as string) || (p.rootCause as string) || "";
      freqMap[key] = {
        pattern: key,
        frequency: 0,
        rootCause: rc,
        root_cause: rc,
        fix: (p.fix as string) || (p.resolution as string) || "",
      };
    }
    freqMap[key].frequency++;
  }
  return jsonRes({ patterns: Object.values(freqMap).sort((a, b) => b.frequency - a.frequency) });
}

export function handleMemoryAndPatrolRoute(pathname: string, deps: MemoryRouteDeps): Response | null {
  if (pathname.startsWith("/api/memory/failures/")) {
    const issueNum = parseInt(pathname.split("/")[4] || "0", 10);
    if (!issueNum || Number.isNaN(issueNum)) return jsonRes({ error: "Invalid issue number" }, 400);
    const allPatterns = deps.readMemoryFiles("failures.json") as Array<Record<string, unknown>>;
    const matched = allPatterns.filter((p) => {
      const issues = (p.issues as number[]) || [];
      return issues.includes(issueNum) || (p.issue as number) === issueNum;
    });
    return jsonRes({ patterns: matched });
  }
  if (pathname === "/api/memory/patterns") return handleFailurePatterns(deps);
  if (pathname === "/api/memory/decisions") return jsonRes({ decisions: deps.readMemoryFiles("decisions.json") });
  if (pathname === "/api/memory/global") {
    const globalPath = join(deps.memoryDir, "global.json");
    let learnings: unknown[] = [];
    if (existsSync(globalPath)) {
      try {
        const data = JSON.parse(readFileSync(globalPath, "utf-8"));
        learnings = Array.isArray(data) ? data : data.learnings || [];
      } catch { /* ignore */ }
    }
    return jsonRes({ learnings });
  }
  if (pathname === "/api/patrol/recent") {
    const events = deps.readEvents();
    const findings = events.filter((e) => e.type === "patrol.finding").slice(-50);
    const runs = events.filter((e) => e.type === "patrol.completed").slice(-20);
    return jsonRes({ findings, runs });
  }
  return null;
}

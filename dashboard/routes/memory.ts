import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { jsonRes } from "../middleware/json.js";
import type { MemoryView } from "../services/factory-feed.js";
import { issueInPath } from "../services/issue-ref.js";
import { decisionsIn, failuresOf } from "../services/run-notes.js";
import type { DaemonEvent } from "../types/index.js";

export interface MemoryRouteDeps {
  memoryDir: string;
  readMemoryFiles: (filename: string) => unknown[];
  readEvents: () => DaemonEvent[];
  /** Null while shipwright has not answered yet; the files of an older version count then. */
  memory: () => MemoryView | null;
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
    const issue = issueInPath(pathname, 4);
    if (!issue) return jsonRes({ error: "Invalid issue number" }, 400);
    return jsonRes({ patterns: failuresOf(deps.readEvents(), issue) });
  }
  const memory = deps.memory();
  if (memory && pathname === "/api/memory/patterns") return jsonRes({ patterns: memory.patterns });
  if (memory && pathname === "/api/memory/global") return jsonRes({ learnings: memory.learnings });
  if (pathname === "/api/memory/patterns") return handleFailurePatterns(deps);
  if (pathname === "/api/memory/decisions") {
    const kept = memory?.decisions ?? deps.readMemoryFiles("decisions.json");
    return jsonRes({ decisions: [...kept, ...decisionsIn(deps.readEvents())] });
  }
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

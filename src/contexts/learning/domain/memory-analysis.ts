/** Pure F1 pattern detection, and artifact learning extraction for `shipwright memory`. */
import type { ProjectPatterns } from "./memory";

function detectNodeDetails(pkgJsonRaw: string, rootFiles: readonly string[]): ProjectPatterns {
  const language = rootFiles.includes("tsconfig.json") ? "typescript" : "javascript";
  let framework = "none";
  let testRunner = "unknown";
  let importStyle = "commonjs";
  try {
    const pkg = JSON.parse(pkgJsonRaw) as Record<string, unknown>;
    if (pkg.type === "module") importStyle = "esm";
    const deps = {
      ...((pkg.dependencies as Record<string, string>) ?? {}),
      ...((pkg.devDependencies as Record<string, string>) ?? {}),
    };
    const names = Object.keys(deps);
    for (const fw of ["next", "express", "fastify", "koa", "hono", "nestjs", "react", "vue"]) {
      if (names.some((d) => d === fw || d.includes(fw))) {
        framework = fw === "next" ? "nextjs" : fw;
        break;
      }
    }
    const testCmd = (pkg.scripts as Record<string, string> | undefined)?.test ?? "";
    if (names.includes("vitest") || testCmd.includes("vitest")) testRunner = "vitest";
    else if (names.includes("jest") || testCmd.includes("jest")) testRunner = "jest";
    else if (testCmd.includes("bun")) testRunner = "bun";
    else if (names.includes("mocha") || testCmd.includes("mocha")) testRunner = "mocha";
  } catch {
    // Keep defaults
  }
  return {
    project: { type: "node", framework, test_runner: testRunner, language },
    conventions: { import_style: importStyle },
  };
}

export function detectProjectPatterns(
  pkgJsonRaw: string | null,
  rootFiles: readonly string[],
): ProjectPatterns {
  if (pkgJsonRaw) return detectNodeDetails(pkgJsonRaw, rootFiles);
  if (rootFiles.includes("Cargo.toml")) {
    return {
      project: { type: "rust", framework: "none", test_runner: "cargo", language: "rust" },
      conventions: { import_style: "commonjs" },
    };
  }
  if (rootFiles.includes("go.mod")) {
    return {
      project: { type: "go", framework: "none", test_runner: "go-test", language: "go" },
      conventions: { import_style: "commonjs" },
    };
  }
  if (rootFiles.includes("pyproject.toml") || rootFiles.includes("requirements.txt")) {
    return {
      project: { type: "python", framework: "none", test_runner: "pytest", language: "python" },
      conventions: { import_style: "commonjs" },
    };
  }
  return {
    project: { type: "unknown", framework: "none", test_runner: "unknown", language: "unknown" },
    conventions: { import_style: "commonjs" },
  };
}

function parseErrorLogLines(
  lines: readonly string[],
): { pattern: string; stage: string; category: string }[] {
  const out: { pattern: string; stage: string; category: string }[] = [];
  for (const raw of lines) {
    try {
      const obj = JSON.parse(raw) as { type?: string; error?: string; stage?: string };
      if (obj.error) {
        out.push({
          pattern: obj.error.slice(0, 140),
          stage: obj.stage ?? obj.type ?? "build",
          category: obj.type ?? "error",
        });
      }
    } catch {
      // ignore non-json lines
    }
  }
  return out;
}

export function extractArtifactsLearnings(input: {
  readonly stateText: string;
  readonly testLogText: string;
  readonly reviewText: string;
  readonly errorLogLines: readonly string[];
}): {
  readonly failures: readonly {
    readonly pattern: string;
    readonly stage: string;
    readonly category: string;
  }[];
  readonly reviewFindings: readonly string[];
  readonly testSummary: string;
} {
  const failures = parseErrorLogLines(input.errorLogLines);
  const reviewFindings = input.reviewText
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("- ") || l.startsWith("* "))
    .slice(0, 20);
  if (failures.length === 0 && reviewFindings.length > 0) {
    failures.push({
      pattern: reviewFindings[0]?.replace(/^[-*]\s*/, "").slice(0, 140) ?? "review finding",
      stage: "review",
      category: "review",
    });
  }
  const testSummary = input.testLogText
    .split("\n")
    .filter((l) => /PASS|FAIL|Tests:|Test Suites:/i.test(l))
    .slice(0, 6)
    .join(" | ");
  return { failures, reviewFindings, testSummary };
}

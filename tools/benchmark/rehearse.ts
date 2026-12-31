/**
 * Plays benchmark tasks from start to end without a model: a scripted engineer that knows each fix
 * works as each contestant in the task's own container, and the benchmark grades the result.
 *
 *   bun tools/benchmark/rehearse.ts <bundle.tar.gz> <task folder…> [--only <contestant>]
 *
 * It costs nothing, so whatever goes wrong is the harness's or Shipwright's own fault. It needs
 * Docker, `harbor` in the PATH and tasks whose config.json has the fix, as those of July 2026 do.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { z } from "zod";
import { buildSteps, type KnownFix, knowsTheFix } from "../factory/foreign/rehearsal";
import { type ModelCall, type ModelTurn, startModel } from "../factory/model-server";
import { type ContestantName, contestantsIn, isPlain, MODEL, runTry } from "./harbor";
import { closeNetwork } from "./prepare-tasks";

/** For a machine whose own network settings the containers need too, such as a company's proxy. */
const EXTRA_COMPOSE = process.env.REHEARSAL_COMPOSE ?? "";

const Config = z.object({
  language: z.string(),
  patch: z.string().min(1),
  test_patch: z.string().min(1),
});

/** The one file that a patch adds. */
export function addedFile(patch: string): { readonly path: string; readonly text: string } {
  const path = /^\+\+\+ b\/(.+)$/m.exec(patch)?.[1];
  const files = patch.match(/^diff --git /gm)?.length;
  if (!path || files !== 1 || !/^new file/m.test(patch))
    throw new Error("a rehearsal needs a task whose hidden tests are one new file");
  const lines = patch.slice(patch.indexOf("\n@@")).split("\n");
  const text = lines.filter((l) => l.startsWith("+")).map((l) => l.slice(1));
  return { path, text: text.join("\n") };
}

/** What an engineer types to run one test file, by the language of the task. */
export function testCommand(language: string, path: string): string {
  const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".";
  if (language === "go") return `go test './${folder}'`;
  if (language === "python") return `python -m pytest --version`;
  if (language === "rust") return "cargo metadata --offline --format-version 1 --quiet";
  if (language === "java") return "java -version";
  return `npx --no-install vitest run '${path}'`;
}

/** Gradle's tests need the module's name, which only whoever writes the test knows. */
function runOne(language: string, path: string): { readonly runOne?: readonly string[] } {
  const module = path.split("/src/")[0]?.replaceAll("/", ":");
  if (language !== "java") return {};
  return { runOne: ["./gradlew", "--offline", `:${module}:test`, "--tests", "{stem}"] };
}

function fixOf(task: string): KnownFix {
  const config = Config.parse(JSON.parse(readFileSync(join(task, "tests/config.json"), "utf8")));
  const { path, text } = addedFile(config.test_patch);
  const mark = config.language === "python" ? "# AC-1" : "// AC-1";
  const acceptance = {
    path,
    test: `${mark}\n${text}`,
    run: testCommand(config.language, path),
    ...runOne(config.language, path),
  };
  return { title: basename(task), patch: config.patch, acceptance };
}

/** What the scripted model says. A plain harness asks for no plans or reviews, only for the fix. */
function engineerFor(fix: KnownFix, contestant: ContestantName): (call: ModelCall) => ModelTurn {
  if (!isPlain(contestant)) return knowsTheFix(fix);
  // It writes its log outside the project, as agents do: a refusal there would hold back this side.
  const [apply = "", run = ""] = buildSteps(fix);
  const steps = [apply, run.replaceAll(".git/tried.log", "/tmp/tried.log")];
  return ({ results }) => {
    const bash = steps[results.length];
    return bash ? { bash } : { text: "Done." };
  };
}

/** The task with its network closed but for the scripted model, as in a real run. */
function closedCopy(task: string, into: string, host: string): string {
  const copy = join(into, "tasks", basename(task));
  cpSync(task, copy, { recursive: true });
  const file = join(copy, "task.toml");
  writeFileSync(file, closeNetwork(readFileSync(file, "utf8"), [host]));
  return copy;
}

/**
 * What a harness sends by itself, which is paid again with each question. The script's answers are the same
 * for all plain harnesses, so their numbers can be compared. A real model works longer, so these are no costs.
 */
export function overhead(sent: readonly number[]): string {
  const kb = (n: number) => `${Math.round(n / 1000)} KB`;
  const all = sent.reduce((a, b) => a + b, 0);
  return `asked the model ${sent.length} times: ${kb(sent[0] ?? 0)} the first time, ${kb(all)} in all`;
}

/** Containers reach this machine at the address of Docker's bridge. */
function bridge(): string {
  const ask = ["network", "inspect", "bridge", "--format", "{{(index .IPAM.Config 0).Gateway}}"];
  return execFileSync("docker", ask, { encoding: "utf8" }).trim();
}

async function rehearse(
  bundle: string,
  task: string,
  jobs: string,
  contestant: ContestantName,
): Promise<boolean> {
  const engineer = engineerFor(fixOf(task), contestant);
  const models = new Set<string>();
  const failures = new Set<string>();
  const sent: number[] = [];
  const host = bridge();
  const model = startModel((call) => {
    models.add(call.model);
    sent.push(call.sent);
    for (const e of call.errors) failures.add(e.slice(0, 300));
    for (const r of call.results) {
      if (/tests ended with [1-9]/.test(r)) failures.add(r.slice(-600));
    }
    return engineer(call);
  }, host);
  const name = `${basename(task)}--${contestant}`;
  const extra = [
    ...["--ae", `ANTHROPIC_BASE_URL=${model.url}`, "--ae", "ANTHROPIC_API_KEY=not-a-real-key"],
    // Pi asks how to talk to any address but Anthropic's own.
    ...(contestant === "plain-pi" ? ["--ak", "model_api=anthropic-messages"] : []),
    ...(EXTRA_COMPOSE ? ["--extra-docker-compose", EXTRA_COMPOSE] : []),
  ];
  const closed = closedCopy(task, join(jobs, contestant), host);
  const trial = await runTry({ task: closed, contestant, bundle, jobs, name, extra });
  model.stop();
  const others = [...models].filter((m) => m !== MODEL);
  const good = trial?.outcome === "solved" && others.length === 0;
  console.log(
    `${good ? "✓" : "✗"} ${name}: ${trial?.outcome ?? "no trial"} (${trial?.ended}), ` +
      `$${trial?.costUsd}, ${trial?.minutes} min, models asked: ${[...models].join(", ")}`,
  );
  console.log(`    ${overhead(sent)}`);
  for (const e of failures) console.log(`    a command of the engineer failed: ${e}`);
  return good;
}

async function main(args: string[]): Promise<number> {
  const at = args.indexOf("--only");
  const contestants = contestantsIn(at < 0 ? "" : (args.splice(at, 2)[1] ?? ""));
  const [bundle, ...tasks] = args;
  if (!bundle || tasks.length === 0) {
    console.error(
      "Usage: rehearse.ts <bundle.tar.gz> <task folder…> [--only <contestant,contestant…>]",
    );
    return 2;
  }
  const jobs = mkdtempSync(join(tmpdir(), "sw-bench-rehearsal-"));
  console.log(`logs: ${jobs}`);
  const plays = tasks.flatMap((t) => contestants.map((c) => rehearse(bundle, resolve(t), jobs, c)));
  return (await Promise.all(plays)).every(Boolean) ? 0 : 1;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));

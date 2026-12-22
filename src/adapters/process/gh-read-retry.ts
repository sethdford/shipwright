/** GitHub is out of reach now and then. A question to it is asked again; a write never is, here. */
import type { ProcessRequest, ProcessResult } from "../../shared/kernel/ports";

/** What `gh` prints when GitHub, or the way to it, was down for a moment. */
export const OUT_OF_REACH =
  /HTTP 5\d\d|timed? ?out|connection (reset|refused)|error connecting to|no such host|could not resolve host|dial tcp|EOF/i;

const WAITS_MS = [1_000, 4_000] as const;
const READS = /^(view|list|diff|checks|status)$/;
const NOUNS = /^(issue|pr|repo|run|release|label|workflow)$/;
/** Without a method, `gh api` posts as soon as it gets a field or a body. */
const SENDS = /^(-f|-F|--field|--raw-field|--input)(=|$)/;

export function isGhRead(argv: readonly string[]): boolean {
  const [program, noun = "", verb = ""] = argv;
  if (program !== "gh") return false;
  if (noun === "search") return true;
  if (noun !== "api") return NOUNS.test(noun) && READS.test(verb);
  const at = argv.findIndex((a) => a === "-X" || a === "--method");
  const method = at < 0 ? argv.find((a) => a.startsWith("--method="))?.slice(9) : argv[at + 1];
  return method === undefined ? !argv.some((a) => SENDS.test(a)) : method.toUpperCase() === "GET";
}

const outOfReach = (r: ProcessResult) =>
  r.exitCode !== 0 && !r.timedOut && OUT_OF_REACH.test(r.stderr);

/** Runs `request`, and up to twice more when it is a question that did not reach GitHub. */
export async function askingAgain(
  request: ProcessRequest,
  run: () => Promise<ProcessResult>,
  sleep: (ms: number) => Promise<unknown> = Bun.sleep,
): Promise<ProcessResult> {
  let result = await run();
  if (!isGhRead(request.argv)) return result;
  for (const ms of WAITS_MS) {
    if (!outOfReach(result) || request.abort?.aborted) return result;
    await sleep(ms);
    result = await run();
  }
  return result;
}

import type { EnvPorts, TestKnowledge } from "../ports";
import { tail } from "./env-run";

/** How one run of a command ended. */
export interface Tried {
  readonly ended: "passes" | "fails" | "slow";
  readonly seconds: number;
  /** The tests that failed, when the output names them. */
  readonly failing: readonly string[];
  readonly why: string;
}

const MAX_NAMES = 50;

interface Place {
  readonly dir: string;
  readonly env: Readonly<Record<string, string>>;
  readonly o: { readonly commandMs: number };
}

/** Runs a plain command in the clean copy, without credentials and never through a shell. */
export async function runClaim(
  ports: EnvPorts,
  tests: TestKnowledge,
  argv: readonly string[],
  place: Place,
  deadline: number,
): Promise<Tried> {
  const started = ports.now();
  const limit = Math.max(1_000, Math.min(place.o.commandMs, deadline - started));
  const ran = await ports.exec.run(argv, place.dir, place.env, limit).catch((cause: unknown) => ({
    exitCode: 127,
    stdout: "",
    stderr: String(cause),
    timedOut: false,
  }));
  const seconds = Math.round((ports.now() - started) / 100) / 10;
  if (ran.timedOut) {
    return {
      ended: "slow",
      seconds,
      failing: [],
      why: `did not end within ${Math.round(seconds)} s`,
    };
  }
  if (ran.exitCode === 0) return { ended: "passes", seconds, failing: [], why: "" };
  const output = `${ran.stdout}\n${ran.stderr}`;
  const failing = tests
    .failedTests(output)
    .map((name) => name.slice(0, 300))
    .slice(0, MAX_NAMES);
  const last = tail(output.trim(), 3).replace(/\s+/g, " ");
  return {
    ended: "fails",
    seconds,
    failing,
    why: `ended with ${ran.exitCode}: ${last}`.slice(0, 400),
  };
}

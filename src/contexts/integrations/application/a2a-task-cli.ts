/** `shipwright a2a task`: how the dashboard's `POST /a2a` takes, shows and cancels tasks. */
import { type A2AAnswer, type A2ATaskPorts, acceptTask, cancelTask, showTask } from "./a2a-tasks";

const USAGE = "shipwright a2a task <accept|show|cancel> --id <id> [--text <msg>] [--budget <usd>]";

/** A text may begin with a dash, so `--text=…` works too. */
function flag(args: readonly string[], name: string): string | undefined {
  const joined = args.find((a) => a.startsWith(`${name}=`));
  if (joined !== undefined) return joined.slice(name.length + 1);
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
}

function answerTo(args: readonly string[], ports: () => A2ATaskPorts): Promise<A2AAnswer> | null {
  const [action] = args;
  const id = flag(args, "--id");
  if (id === undefined) return null;
  if (action === "show") return showTask(ports(), id);
  if (action === "cancel") return cancelTask(ports(), id);
  if (action !== "accept") return null;
  const asked = flag(args, "--budget");
  const budgetUsd = asked === undefined ? undefined : Number(asked);
  if (Number.isNaN(budgetUsd)) return null;
  const text = flag(args, "--text") ?? "";
  return acceptTask(ports(), { id, text, ...(budgetUsd === undefined ? {} : { budgetUsd }) });
}

/**
 * Prints `{"result": task}` or `{"error": {code, message}}`, the two halves of a JSON-RPC answer.
 * A refusal is an answer too, so only a wrong call exits with an error.
 */
export async function runA2ATask(
  args: readonly string[],
  ports: () => A2ATaskPorts,
  io: { out(line: string): void; err(line: string): void },
): Promise<number> {
  const answer = await answerTo(args, ports);
  if (answer === null) {
    io.err(`✗ Usage: ${USAGE}`);
    return 1;
  }
  io.out(JSON.stringify(answer.ok ? { result: answer.value } : { error: answer.error }));
  return 0;
}

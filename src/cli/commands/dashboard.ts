/** Thin CLI command for `shipwright dashboard`. */
import { memoryView } from "../../contexts/learning";
import { runDashboardCli } from "../../contexts/observability";
import type { Command, CommandContext } from "../command";

/** Enough for the numbers of each tier; every run leaves two. */
const NEWEST_ROUTING_RECORDS = 2000;

/** What `read` gives; nothing when it, or the store under it, can't be read. */
const ifReadable = <T>(read: () => Promise<T>): Promise<T | undefined> =>
  Promise.resolve()
    .then(read)
    .catch(() => undefined);

/** A part that can't be read is left out, so the page still shows the runs. */
async function keptBeside(ctx: CommandContext): Promise<object> {
  const [memory, routing, model] = await Promise.all([
    ifReadable(() => memoryView(ctx.memory())),
    ifReadable(() => ctx.routing().log.read()),
    ifReadable(() => ctx.verifier().store.load()),
  ]);
  return {
    ...(memory ? { memory } : {}),
    ...(routing?.ok ? { routing: routing.value.slice(-NEWEST_ROUTING_RECORDS) } : {}),
    ...(model?.ok ? { verifier_model: model.value } : {}),
  };
}

export const dashboardCommand: Command = {
  name: "dashboard",
  aliases: ["dash"],
  summary: "Launch, build, stop, or inspect the Shipwright live web dashboard",
  usage: "shipwright dashboard <start|stop|status|build|feed|help>",
  run(args, ctx) {
    const io = {
      out: (line: string) => ctx.io.out(`${line}\n`),
      err: (line: string) => ctx.io.err(`${line}\n`),
    };
    const daemon = () => ctx.observability().status.readDaemonState();
    return runDashboardCli(args, ctx.workspace(), io, daemon, () => keptBeside(ctx));
  },
};

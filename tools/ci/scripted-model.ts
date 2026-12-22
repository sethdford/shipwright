import { startModel } from "../factory/model-server";

/** A model that asks for each Bash command in turn, then answers "done". */
export function startScriptedModel(commands: readonly string[]) {
  const results: string[] = [];
  const model = startModel((call) => {
    call.results.forEach((result, i) => {
      results[i] = result;
    });
    const next = commands[call.results.length];
    return next === undefined ? { text: "done" } : { bash: next };
  });
  return { url: model.url, results, stop: model.stop };
}

import type { AcceptanceMode, PipelineStartOptions, PipelineTemplate } from "./pipeline-types";

/** The mode a switch names, or undefined when it is unset. An unknown value means `enforce`. */
export function parseAcceptanceMode(raw: unknown): AcceptanceMode | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const v = String(raw).trim().toLowerCase();
  if (v === "off" || v === "false" || v === "0") return "off";
  if (v === "warn" || v === "advisory") return "warn";
  return "enforce";
}

/** `acceptance.mode` and `acceptance.command` (a JSON argv with `{file}`) of a pipeline template. */
export function parseTemplateAcceptance(raw: unknown): Pick<PipelineTemplate, "acceptance"> {
  if (typeof raw !== "object" || raw === null) return {};
  const { mode: rawMode, command } = raw as Record<string, unknown>;
  const mode = parseAcceptanceMode(rawMode);
  const argv =
    Array.isArray(command) && command.length > 0 && command.every((c) => typeof c === "string")
      ? (command as string[])
      : undefined;
  return { acceptance: { ...(mode ? { mode } : {}), ...(argv ? { command: argv } : {}) } };
}

/** Flag, then environment (both already in `opts`), then the template, then `enforce`. */
export function resolveAcceptance(
  opts: PipelineStartOptions,
  template: PipelineTemplate,
): PipelineStartOptions & { readonly acceptanceMode: AcceptanceMode } {
  const command = opts.acceptanceCommand ?? template.acceptance?.command;
  return {
    ...opts,
    acceptanceMode: opts.acceptanceMode ?? template.acceptance?.mode ?? "enforce",
    ...(command ? { acceptanceCommand: command } : {}),
  };
}

/**
 * A check that was given nothing to check has not passed. Commands that ship built-in sample data
 * run it only for the `demo` subcommand; anything else without input is refused here.
 */
export function refuseWithoutInput(
  args: readonly string[],
  command: string,
  needed: string,
  io: { out(line: string): void },
): number | null {
  if (args[0] === "demo") return null;
  const error = `nothing was checked: pass ${needed}, or run \`shipwright ${command} demo\` to see the built-in sample data`;
  io.out(
    args.includes("--json")
      ? JSON.stringify({ passed: false, error }, null, 2)
      : `${command} [NOT CHECKED]: ${error}`,
  );
  return 2;
}

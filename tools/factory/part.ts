/** `--part 2/3` leaves every third scenario, from the second on, so that three machines share them. */
export function takePart(args: readonly string[]) {
  const at = args.indexOf("--part");
  if (at < 0) return { part: () => true, rest: args };
  const [, nth, of] = /^(\d+)\/(\d+)$/.exec(args[at + 1] ?? "") ?? [];
  const [mine, parts] = [Number(nth), Number(of)];
  if (!(mine >= 1 && mine <= parts)) throw new Error("--part needs a part of a whole, such as 2/3");
  return {
    part: (_: unknown, index: number) => index % parts === mine - 1,
    rest: args.toSpliced(at, 2),
  };
}

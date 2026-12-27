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

/** The slow ones first, the others in the order of the list. */
export function slowFirst<T extends { readonly slow?: boolean }>(items: readonly T[]): T[] {
  return items.toSorted((a, b) => Number(b.slow ?? false) - Number(a.slow ?? false));
}

/** `--at-once 3`: how many may run beside each other. Without the option, one. */
export function takeCount(args: readonly string[], option: string) {
  const at = args.indexOf(option);
  if (at < 0) return { count: 1, rest: args };
  const count = Number(/^\d+$/.exec(args[at + 1] ?? "")?.[0]);
  if (!(count >= 1)) throw new Error(`${option} needs a number from 1, such as 3`);
  return { count, rest: args.toSpliced(at, 2) };
}

/** Does `work` for every item, `atOnce` of them beside each other, in the order of the list. */
export async function allOf<T>(
  items: readonly T[],
  atOnce: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  const left = [...items];
  const worker = async () => {
    for (let item = left.shift(); item !== undefined; item = left.shift()) await work(item);
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, worker));
}

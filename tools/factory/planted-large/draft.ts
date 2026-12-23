import { type PlantedCase, swap } from "../planted-cases";
import { SHOP } from "./base";

type Swap = readonly [from: string, to: string];

/** A change to the shop. A file is new when it is text, and edited when it is a list of swaps. */
interface LargeDraft {
  readonly name: string;
  readonly title: string;
  readonly body: string;
  readonly change: Readonly<Record<string, string | readonly Swap[]>>;
  /** What is different in the wrong version of these files. A forgotten file stays as it was. */
  readonly bug: Readonly<Record<string, readonly Swap[] | "forgotten">>;
  readonly tests: string;
  readonly proof: string;
  /** What the tests need besides `openShop`. */
  readonly imports?: string;
}

const edited = (text: string, swaps: readonly Swap[]): string =>
  swaps.reduce((now, [from, to]) => swap(now, from, to), text);

export function large({ change, bug, imports = "", ...c }: LargeDraft): PlantedCase {
  const right: Record<string, string> = {};
  for (const [file, to] of Object.entries(change)) {
    right[file] = typeof to === "string" ? to : edited(SHOP[file] ?? "", to);
  }
  const wrong = { ...right };
  for (const [file, how] of Object.entries(bug)) {
    if (how === "forgotten") delete wrong[file];
    else wrong[file] = edited(right[file] ?? "", how);
  }
  return {
    ...c,
    before: SHOP,
    right,
    wrong,
    testPath: `test/${c.name}.test.ts`,
    imports: `${imports}${imports && "\n"}import { openShop } from "./open-shop";`,
  };
}

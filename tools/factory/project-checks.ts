/** Projects with checks of their own (ADR-0088): a record of their bookings, and a smart contract. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildSteps, FEATURES, featureOf, goodEngineer, roleOf } from "./engineer";
import type { ModelCall, ModelTurn } from "./model-server";
import { SHIPWRIGHT, type World } from "./world";

const tokens = { input: 4000, output: 400 };
const refused = (call: ModelCall, why: string): boolean =>
  call.prompt.includes("The project's checks refuse this change") && call.prompt.includes(why);

/** Builds with other steps until the checks have said `why`; good at everything else. */
const until =
  (why: string, steps: (good: readonly string[]) => readonly string[]) =>
  (call: ModelCall): ModelTurn => {
    const feature = featureOf(call, FEATURES);
    if (!feature || roleOf(call.prompt) !== "build" || refused(call, why))
      return goodEngineer(call);
    const next = steps(buildSteps(feature))[call.results.length];
    return next ? { bash: next, tokens } : { text: "Done. LOOP_COMPLETE", tokens };
  };

/** Books a fee for `reaches(100, 200)`, which the issue does not ask for. No test tries it. */
export const feeSlipper = until("double-entry imbalance", (good) =>
  good.map((step) => step.replace("a >= b", "a === 100 ? 9 : a >= b")),
);

/** The usual template, and beside it the project's own command and limits. */
function templateWithLedger(): string {
  const file = join(SHIPWRIGHT, "templates", "pipelines", "autonomous.json");
  const template = JSON.parse(readFileSync(file, "utf8")) as {
    stages: { id: string; config: Record<string, unknown> }[];
  };
  for (const s of template.stages) {
    if (s.id === "steward") Object.assign(s.config, { poll_interval_s: 1 });
    if (s.id === "compound_quality") {
      const ledger = { dual_control_cents: 10_000 };
      Object.assign(s.config, { evidence_cmd: "bun bookings.ts", ledger });
    }
  }
  return JSON.stringify(template);
}

/** Books one payment of 100 with the fee that the code asks for, and prints it. */
const BOOKINGS = `import * as calc from "./calc";
const fee = "reaches" in calc ? (calc.reaches as (a: number, b: number) => number)(100, 200) : 0;
const leg = (account: string, side: string, amountCents: number) => ({ account, side, amountCents });
const legs = [leg("cash", "debit", 100), leg("sales", "credit", 100 + fee)];
console.log("booked", legs.length);
console.log(JSON.stringify({ ledger: [{ txId: "t1", idempotencyKey: "k1", preparerId: "ann", legs }] }));
`;

export const bookingProject = (): Readonly<Record<string, string>> => ({
  "bookings.ts": BOOKINGS,
  "templates/pipelines/autonomous.json": templateWithLedger(),
});

const contract = (body: string) =>
  `contract Vault {\n  mapping(address => uint) balances;\n  function withdraw(uint amount) external {\n${body}\n  }\n}`;
const PAY = '    (bool sent, ) = msg.sender.call{value: amount}("");\n    require(sent);';
const TAKE = "    balances[msg.sender] -= amount;";
export const SAFE_VAULT = `${contract(`${TAKE}\n${PAY}`)}\n`;

const writeVault = (text: string) =>
  `cat > contracts/Vault.sol <<'SOL'\n${text}\nSOL\ngit add contracts && git commit -q -m "refactor: tidy the vault"`;

/** Tidies the contract on the way, and pays before it books: the classic reentrancy hole. */
const holeDigger = until("SOL-03", (good) => [...good, writeVault(contract(`${PAY}\n${TAKE}`))]);

/** Puts the contract right once the check has named the function. */
export function contractEngineer(call: ModelCall): ModelTurn {
  const feature = featureOf(call, FEATURES);
  if (!feature || roleOf(call.prompt) !== "build" || !refused(call, "SOL-03"))
    return holeDigger(call);
  const steps = [...buildSteps(feature), writeVault(SAFE_VAULT.trimEnd())];
  const next = steps[call.results.length];
  return next ? { bash: next, tokens } : { text: "Done. LOOP_COMPLETE", tokens };
}

/** The hole was written, was refused once, and is not on main. */
export async function vaultIsSafe(w: World, until: () => boolean): Promise<readonly string[]> {
  while (!until()) await Bun.sleep(500);
  const refusals = w.logs().match(/SOL-03/g)?.length ?? 0;
  return [
    ...(refusals > 0 ? [] : ["no check named the hole in the contract"]),
    ...(w.git.read("main", "contracts/Vault.sol")?.trim() === SAFE_VAULT.trim()
      ? []
      : ["the contract on main is not the safe one"]),
  ];
}

/** The ledger check is what found the wrong booking. */
export async function ledgerRefused(w: World, until: () => boolean): Promise<readonly string[]> {
  while (!until()) await Bun.sleep(500);
  return w.logs().includes("double-entry imbalance") ? [] : ["no check named the wrong booking"];
}

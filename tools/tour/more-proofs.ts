/** What the checking and proving commands say about good and about bad input. */
import type { Stop } from "./stop";

const z3 = "z3" as const;

export const MORE_PROOFS: readonly Stop[] = [
  {
    argv: "prove --preset budget-cap --out samples/cert.json --sarif samples/p.sarif",
    says: /1 proved, 0 counterexamples/,
    needs: z3,
  },
  { argv: "prove --preset nothing", code: 1, says: /Unknown preset/ },
  { argv: "prove --file samples/true.smt2", says: /1 proved/, needs: z3 },
  { argv: "prove --file samples/false.smt2", code: 2, says: /1 counterexample/, needs: z3 },
  { argv: "prove --file samples/spec.md", code: 1, says: /No SMT-LIB2/ },
  { argv: "prove --synthesize calc.ts", code: 2, says: /NOT CHECKED/ },
  { argv: "prove --synthesize samples/divide.ts", code: 2, says: /COUNTEREXAMPLE/, needs: z3 },
  { argv: "prove --cve calc.ts", code: 2, says: /NOT CHECKED/ },
  { argv: "prove --polyglot samples/copy.c", code: 2, says: /polyglot/ },
  { argv: "prove --polyglot calc.ts", code: 1, says: /Unsupported/ },
  { argv: "prove --spec-lock calc.ts calc.ts", code: 2, says: /NOT CHECKED/ },
  { argv: "prove --backend rattle --file samples/lib.rt --contracts-only", says: /contract/ },
  { argv: "prove dual-kernel --self-test", says: /PASS/, needs: "cargo" },
  { argv: "prove dual-kernel --lrat-demo", says: /PASS/, needs: "cargo" },
  { argv: "prove dual-kernel --export none.json", code: 1, says: /Cannot read/ },
  { argv: "prove lean", says: /prove lean \[PASS\]/, needs: "lean" },
  { argv: "prove bitvec", says: /PASS/, needs: z3 },
  { argv: "prove binary", says: /PASS/, needs: "cargo" },
  { argv: "prove receipt", code: 1, says: /not a proof/ },
];

export const MORE_VERIFIED: readonly Stop[] = [
  { argv: "trust gate", says: /auto-merge=false/ },
  { argv: "trust sign samples/evidence.json", code: 1, says: /Not a ProofReceipt/ },
  { argv: "trust sign samples/receipt.json --out samples/att.json", says: /ed25519/ },
  { argv: "trust verify samples/att.json", says: /./ },
  { argv: "trust verify none.json", code: 1, says: /Could not read/ },
  { argv: "a2a discover http://10.0.0.1", code: 1, says: /use https/ },
  { argv: "a2a get http://127.0.0.1:1 --allow-loopback", code: 1, says: /--task-id <id> is/ },
  { argv: "a2a cancel http://127.0.0.1:1 --task-id t --allow-loopback", code: 1, says: /connect/ },
  { argv: "a2a task show --id nobody", says: /Task not found: nobody/ },
  { argv: "a2a task accept --id t --text Hi --budget 1", says: /may cost up to \$12/ },
  {
    argv: "a2a send http://127.0.0.1:1 --skill x --text hi --allow-loopback",
    code: 1,
    says: /Unable to connect/,
  },
  {
    argv: "a2a stream http://127.0.0.1:1 --skill x --text hi --allow-loopback",
    code: 1,
    says: /Unable to connect/,
  },
];

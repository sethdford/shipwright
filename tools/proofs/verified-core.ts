/**
 * Keeps the Lean and SMT versions of the verified core equal to its TypeScript source (ADR-0046).
 *   bun tools/proofs/verified-core.ts            write the generated files
 *   bun tools/proofs/verified-core.ts --check    fail when a generated file is stale
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  emitLeanCore,
  emitSmtCore,
  LEAN_CORE_PATH,
  SMT_CORE_PATH,
  VERIFIED_CORE_PATH,
} from "../../src/contexts/quality/domain/core-emit";

const ROOT = resolve(import.meta.dir, "../..");
const source = readFileSync(join(ROOT, VERIFIED_CORE_PATH), "utf8");
const outputs = [
  { path: LEAN_CORE_PATH, text: emitLeanCore(source) },
  { path: SMT_CORE_PATH, text: emitSmtCore(source) },
];

if (process.argv.includes("--check")) {
  const stale = outputs.filter((o) => readFileSync(join(ROOT, o.path), "utf8") !== o.text);
  for (const o of stale) {
    console.error(`${o.path} does not match ${VERIFIED_CORE_PATH}. Run \`bun run proofs:gen\`.`);
  }
  if (stale.length > 0) process.exit(1);
  console.log("verified core ok: the Lean and SMT files match the TypeScript source");
} else {
  for (const o of outputs) writeFileSync(join(ROOT, o.path), o.text);
}

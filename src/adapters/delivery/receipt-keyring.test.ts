import { describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv } from "../../testing/test-env";
import { FileReceiptKeyring } from "./receipt-keyring";

const DIGEST = "1".repeat(64);

function withHomes(run: (homes: { a: string; b: string }) => Promise<void>): Promise<void> {
  const env = createTestEnv();
  return run({ a: join(env.root, "a"), b: join(env.root, "b") }).finally(() => env.cleanup());
}

/** What an operator does to trust another machine: copy its public key over. */
function trust(home: string, signerHome: string): void {
  const dir = join(home, ".shipwright", "trusted-keys");
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(signerHome, ".shipwright", "keys", "receipts.pub.pem"), join(dir, "peer.pem"));
}

describe("FileReceiptKeyring", () => {
  test("trusts its own seal, and only for the receipt and kind it was made for", () =>
    withHomes(async ({ a }) => {
      const keys = new FileReceiptKeyring(a);
      const seal = await keys.seal("machine-proof", DIGEST);
      expect((await keys.check("machine-proof", DIGEST, seal)).trusted).toBe(true);
      expect((await keys.check("machine-proof", "2".repeat(64), seal)).trusted).toBe(false);
      expect((await keys.check("supply-chain", DIGEST, seal)).trusted).toBe(false);
    }));

  test("keeps the private key readable by its owner only", () =>
    withHomes(async ({ a }) => {
      await new FileReceiptKeyring(a).seal("machine-proof", DIGEST);
      const mode = statSync(join(a, ".shipwright", "keys", "receipts.priv.pem")).mode & 0o777;
      expect(mode).toBe(0o600);
    }));

  test("refuses another signer until its public key is put in trusted-keys", () =>
    withHomes(async ({ a, b }) => {
      const seal = await new FileReceiptKeyring(b).seal("machine-proof", DIGEST);
      const keys = new FileReceiptKeyring(a);
      const before = await keys.check("machine-proof", DIGEST, seal);
      expect(before.trusted).toBe(false);
      expect(before.reason).toContain("not a trusted key");
      trust(a, b);
      expect((await keys.check("machine-proof", DIGEST, seal)).trusted).toBe(true);
    }));

  test("does not take trust from the public key file next to the private key", () =>
    withHomes(async ({ a, b }) => {
      const keys = new FileReceiptKeyring(a);
      await keys.seal("machine-proof", DIGEST);
      const forged = await new FileReceiptKeyring(b).seal("machine-proof", DIGEST);
      const pub = (home: string) => join(home, ".shipwright", "keys", "receipts.pub.pem");
      writeFileSync(pub(a), readFileSync(pub(b)));
      expect((await keys.check("machine-proof", DIGEST, forged)).trusted).toBe(false);
    }));

  test("requires the post-quantum signature whenever the key has one", () =>
    withHomes(async ({ a }) => {
      const keys = new FileReceiptKeyring(a);
      const seal = await keys.seal("machine-proof", DIGEST);
      const check = await keys.check("machine-proof", DIGEST, seal);
      expect(check.postQuantum).toBe(seal.mlDsa65Base64 !== undefined);
      if (!seal.mlDsa65Base64) return; // this runtime has no ML-DSA
      const { mlDsa65Base64: _, ...stripped } = seal;
      expect((await keys.check("machine-proof", DIGEST, stripped)).trusted).toBe(false);
    }));

  test("refuses a missing or malformed seal", () =>
    withHomes(async ({ a }) => {
      const keys = new FileReceiptKeyring(a);
      for (const bad of [undefined, null, "seal", {}, { schema: "receipt-seal-v1", keyId: "x" }]) {
        expect((await keys.check("machine-proof", DIGEST, bad)).trusted).toBe(false);
      }
    }));
});

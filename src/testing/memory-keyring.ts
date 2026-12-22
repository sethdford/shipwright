import { createHash, createHmac } from "node:crypto";
import { parseSeal, type ReceiptKeyring, sealMessage } from "../shared/kernel/receipt-seal";

/** A keyring for unit tests. It trusts only seals made with the same secret. */
export function memoryKeyring(secret = "test"): ReceiptKeyring {
  const keyId = createHash("sha256").update(secret).digest("hex");
  const sign = (kind: Parameters<ReceiptKeyring["seal"]>[0], digest: string) =>
    createHmac("sha256", secret).update(sealMessage(kind, digest)).digest("base64");
  let counter = 0;
  return {
    seal: async (kind, digest) => ({
      schema: "receipt-seal-v1",
      keyId,
      ed25519Base64: sign(kind, digest),
    }),
    check: async (kind, digest, raw) => {
      const seal = parseSeal(raw);
      const trusted = seal?.keyId === keyId && seal.ed25519Base64 === sign(kind, digest);
      return { trusted, reason: trusted ? "Sealed by the test key." : "Not a trusted seal." };
    },
    randomHex: (bytes) =>
      createHash("sha512")
        .update(`${secret}:${counter++}`)
        .digest("hex")
        .slice(0, bytes * 2),
  };
}

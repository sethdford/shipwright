/**
 * Receipt seals (ADR-0044). The private key is ~/.shipwright/keys/receipts.priv.pem; public keys of
 * other trusted signers are the .pem files in ~/.shipwright/trusted-keys. A key file holds an Ed25519
 * key, plus an ML-DSA-65 key when the runtime that created it supports one.
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  sign as nodeSign,
  verify as nodeVerify,
  randomBytes,
} from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  parseSeal,
  type ReceiptKeyring,
  type ReceiptKind,
  type ReceiptSeal,
  type SealCheck,
  sealMessage,
} from "../../shared/kernel/receipt-seal";

interface TrustedKey {
  readonly keyId: string;
  readonly ed25519: KeyObject;
  readonly mlDsa65?: KeyObject;
}

const PEM_BLOCK = /-----BEGIN ([A-Z ]+)-----[^-]+-----END \1-----/g;

function newPrivatePem(): string {
  const pem = (key: KeyObject) => key.export({ type: "pkcs8", format: "pem" }).toString();
  const ed25519 = pem(generateKeyPairSync("ed25519").privateKey);
  try {
    // Older Bun and Node versions reject this key type; the seal is then Ed25519 only.
    return `${ed25519.trim()}\n${pem(generateKeyPairSync("ml-dsa-65" as "ed25519").privateKey)}`;
  } catch {
    return ed25519;
  }
}

/** Every block must load. Skipping one would quietly drop the post-quantum requirement. */
function loadKeys(pem: string, load: (block: string) => KeyObject): readonly KeyObject[] {
  return [...pem.matchAll(PEM_BLOCK)].map((m) => load(m[0]));
}

function toTrustedKey(pem: string): TrustedKey | null {
  try {
    const keys = loadKeys(pem, (block) => createPublicKey(block));
    const [ed25519, mlDsa65] = keys;
    if (ed25519?.asymmetricKeyType !== "ed25519" || keys.length > 2) return null;
    if (mlDsa65 && String(mlDsa65.asymmetricKeyType) !== "ml-dsa-65") return null;
    const hash = createHash("sha256");
    for (const key of keys) hash.update(key.export({ type: "spki", format: "der" }));
    return { keyId: hash.digest("hex"), ed25519, ...(mlDsa65 ? { mlDsa65 } : {}) };
  } catch {
    return null;
  }
}

function signatureOk(message: Buffer, key: KeyObject, base64: string | undefined): boolean {
  return Boolean(base64) && nodeVerify(null, message, key, Buffer.from(base64 ?? "", "base64"));
}

export class FileReceiptKeyring implements ReceiptKeyring {
  private readonly privatePath: string;
  private readonly publicPath: string;
  private readonly trustedDir: string;

  constructor(home: string) {
    this.privatePath = join(home, ".shipwright", "keys", "receipts.priv.pem");
    this.publicPath = join(home, ".shipwright", "keys", "receipts.pub.pem");
    this.trustedDir = join(home, ".shipwright", "trusted-keys");
  }

  /** The first writer wins: a hard link fails if another process created the key in between. */
  private privatePem(): string {
    if (!existsSync(this.privatePath)) {
      mkdirSync(dirname(this.privatePath), { recursive: true, mode: 0o700 });
      const tmp = `${this.privatePath}.${process.pid}.${this.randomHex(4)}`;
      writeFileSync(tmp, newPrivatePem(), { mode: 0o600, flag: "wx" });
      try {
        linkSync(tmp, this.privatePath);
      } catch (cause) {
        if ((cause as { code?: string }).code !== "EEXIST") throw cause;
      } finally {
        rmSync(tmp, { force: true });
      }
    }
    const pem = readFileSync(this.privatePath, "utf8");
    if (!existsSync(this.publicPath)) {
      const blocks = loadKeys(pem, (block) => createPublicKey(block)).map((key) =>
        key.export({ type: "spki", format: "pem" }).toString().trim(),
      );
      writeFileSync(this.publicPath, `${blocks.join("\n")}\n`);
    }
    return pem;
  }

  /** This machine's own key is derived from its private key, so editing the .pub file changes nothing. */
  private trustedKey(keyId: string): TrustedKey | undefined {
    const files = existsSync(this.privatePath) ? [this.privatePath] : [];
    if (existsSync(this.trustedDir)) {
      for (const name of readdirSync(this.trustedDir)) {
        if (name.endsWith(".pem")) files.push(join(this.trustedDir, name));
      }
    }
    for (const file of files) {
      const key = toTrustedKey(readFileSync(file, "utf8"));
      if (key?.keyId === keyId) return key;
    }
    return undefined;
  }

  async seal(kind: ReceiptKind, digestHex: string): Promise<ReceiptSeal> {
    const pem = this.privatePem();
    const own = toTrustedKey(pem);
    const [ed25519, mlDsa65] = loadKeys(pem, (block) => createPrivateKey(block));
    if (!own || !ed25519)
      throw new Error(`This runtime cannot use the receipt key in ${this.privatePath}`);
    const message = Buffer.from(sealMessage(kind, digestHex), "utf8");
    return {
      schema: "receipt-seal-v1",
      keyId: own.keyId,
      ed25519Base64: nodeSign(null, message, ed25519).toString("base64"),
      ...(mlDsa65 ? { mlDsa65Base64: nodeSign(null, message, mlDsa65).toString("base64") } : {}),
    };
  }

  async check(kind: ReceiptKind, digestHex: string, raw: unknown): Promise<SealCheck> {
    const seal = parseSeal(raw);
    if (!seal) return { trusted: false, reason: "Receipt seal is missing or malformed." };
    const { keyId } = seal;
    const key = this.trustedKey(keyId);
    if (!key) {
      const reason = `Signer ${keyId.slice(0, 12)} is not a trusted key. To trust it, put its public key (.pem) in ${this.trustedDir}.`;
      return { trusted: false, keyId, reason };
    }
    const message = Buffer.from(sealMessage(kind, digestHex), "utf8");
    const valid =
      signatureOk(message, key.ed25519, seal.ed25519Base64) &&
      (!key.mlDsa65 || signatureOk(message, key.mlDsa65, seal.mlDsa65Base64));
    if (!valid)
      return { trusted: false, keyId, reason: "Receipt seal does not match this receipt." };
    const postQuantum = key.mlDsa65 !== undefined;
    const how = postQuantum ? "Ed25519 + ML-DSA-65" : "Ed25519";
    return {
      trusted: true,
      keyId,
      postQuantum,
      reason: `Sealed by trusted key ${keyId.slice(0, 12)} (${how}).`,
    };
  }

  randomHex(bytes: number): string {
    return randomBytes(bytes).toString("hex");
  }
}

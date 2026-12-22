/** F5-compliant cryptographic signing/verification adapter for `shipwright trust` (Ed25519 / HMAC-SHA256). */
import {
  createHash,
  createHmac,
  generateKeyPairSync,
  sign as nodeSign,
  verify as nodeVerify,
  timingSafeEqual,
} from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  AttestationSignature,
  GitDiffScope,
  SigstoreSignRequest,
  SigstoreVerifyResult,
  TrustPort,
} from "../../contexts/delivery";
import type { Durability } from "../../shared/kernel/durability";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { err, ok, type Result } from "../../shared/kernel/result";
import { resolvePaths } from "../paths";
import { NodeArtifactStore } from "../state/node-artifact-store";
import { appendStateEntry } from "../state/state-lease";
import { type SigstoreBundle, signKeylessSigstoreBundle } from "./sigstore-bundle";
import { verifySigstoreBundle } from "./sigstore-verify";

const TRUST_STREAM = "delivery:trust";

function parseNumstat(raw: string): GitDiffScope {
  const files: string[] = [];
  let linesChanged = 0;
  for (const line of raw.split("\n")) {
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const added = Number.parseInt(parts[0] ?? "0", 10) || 0;
    const removed = Number.parseInt(parts[1] ?? "0", 10) || 0;
    const path = parts.slice(2).join("\t").trim();
    if (path) files.push(path);
    linesChanged += added + removed;
  }
  return { files, linesChanged };
}

export class CryptoTrustPort implements TrustPort {
  private readonly artifacts = new NodeArtifactStore();
  private readonly home: string;

  constructor(
    private readonly runner: ProcessRunner,
    private readonly durability: Durability,
    private readonly env: Readonly<Record<string, string | undefined>>,
    private readonly cwd: () => string,
  ) {
    this.home = resolvePaths(env).home;
  }

  private keyDir(): string {
    return join(this.home, ".shipwright", "keys");
  }

  private async ensureEd25519Keypair(keyId: string): Promise<{ privPem: string; pubPem: string }> {
    const safeId = keyId.replace(/[^a-zA-Z0-9._-]/g, "_");
    const privPath = join(this.keyDir(), `${safeId}.ed25519.priv.pem`);
    const pubPath = join(this.keyDir(), `${safeId}.ed25519.pub.pem`);
    if (existsSync(privPath) && existsSync(pubPath)) {
      chmodSync(privPath, 0o600); // keys made before v17 were readable by other users
      return {
        privPem: readFileSync(privPath, "utf8"),
        pubPem: readFileSync(pubPath, "utf8"),
      };
    }
    mkdirSync(this.keyDir(), { recursive: true, mode: 0o700 });
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const privPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    await this.artifacts.write(privPath, privPem, 0o600);
    await this.artifacts.write(pubPath, pubPem);
    return { privPem, pubPem };
  }

  sha256Hex(text: string): string {
    return createHash("sha256").update(text).digest("hex");
  }

  async signPayload(payloadBase64: string, keyId: string): Promise<AttestationSignature> {
    const secret = this.env.SHIPWRIGHT_ATTESTATION_KEY;
    if (secret) {
      const sig = createHmac("sha256", secret).update(payloadBase64).digest("base64");
      return { keyid: keyId, alg: "hmac-sha256", sig };
    }
    const { privPem } = await this.ensureEd25519Keypair(keyId);
    const sig = nodeSign(null, Buffer.from(payloadBase64, "utf8"), privPem).toString("base64");
    return { keyid: keyId, alg: "ed25519", sig };
  }

  async verifyPayload(payloadBase64: string, sig: AttestationSignature): Promise<boolean> {
    if (sig.alg === "hmac-sha256") {
      const secret = this.env.SHIPWRIGHT_ATTESTATION_KEY;
      if (!secret) return false;
      const expected = createHmac("sha256", secret).update(payloadBase64).digest();
      const got = Buffer.from(sig.sig, "base64");
      return expected.length === got.length && timingSafeEqual(expected, got);
    }
    const safeId = sig.keyid.replace(/[^a-zA-Z0-9._-]/g, "_");
    const pubPath = join(this.keyDir(), `${safeId}.ed25519.pub.pem`);
    if (!existsSync(pubPath)) return false;
    try {
      const pubPem = readFileSync(pubPath, "utf8");
      return nodeVerify(
        null,
        Buffer.from(payloadBase64, "utf8"),
        pubPem,
        Buffer.from(sig.sig, "base64"),
      );
    } catch {
      return false;
    }
  }

  async signSigstoreBundle(
    payloadBase64: string,
    opts: SigstoreSignRequest,
  ): Promise<Result<string, string>> {
    const token =
      this.env.SHIPWRIGHT_OIDC_TOKEN?.trim() ||
      this.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN?.trim() ||
      "";
    const issuer =
      opts.oidcIssuer ??
      this.env.SHIPWRIGHT_OIDC_ISSUER ??
      "https://token.actions.githubusercontent.com";
    const subject =
      opts.oidcSubject ??
      this.env.SHIPWRIGHT_OIDC_SUBJECT ??
      "https://github.com/sethdford/shipwright/.github/workflows/shipwright-pipeline.yml@refs/heads/main";
    const res = await signKeylessSigstoreBundle({
      payloadBase64,
      oidcToken: token,
      oidcIssuer: issuer,
      oidcSubject: subject,
      fulcioUrl: opts.fulcioUrl ?? this.env.SHIPWRIGHT_FULCIO_URL,
      rekorUrl: opts.rekorUrl ?? this.env.SHIPWRIGHT_REKOR_URL,
    });
    if (!res.ok) return res;
    return ok(JSON.stringify(res.value, null, 2));
  }

  async verifySigstoreBundle(
    bundleJson: string,
    expectedIssuer: string,
    expectedSubjectPattern: string,
  ): Promise<Result<SigstoreVerifyResult, string>> {
    let bundle: SigstoreBundle;
    try {
      bundle = JSON.parse(bundleJson) as SigstoreBundle;
    } catch {
      return err("Invalid Sigstore bundle JSON");
    }
    const chainPem = this.privateFulcioChain();
    if (!chainPem.ok) return chainPem;
    const res = verifySigstoreBundle(bundle, {
      expectedIssuer,
      expectedSubjectPattern: new RegExp(expectedSubjectPattern),
      ...(chainPem.value ? { chainPem: chainPem.value } : {}),
    });
    if (!res.ok) return res;
    return ok({ ...res.value, payloadBase64: bundle.dsseEnvelope.payload });
  }

  /** A private Fulcio needs its own CA file; without one the public Sigstore chain is used. */
  private privateFulcioChain(): Result<readonly string[] | undefined, string> {
    const path = this.env.SHIPWRIGHT_FULCIO_CHAIN;
    if (!path) return ok(undefined);
    try {
      const certs = readFileSync(path, "utf8").match(
        /-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g,
      );
      return certs ? ok(certs) : err(`SHIPWRIGHT_FULCIO_CHAIN has no certificates: ${path}`);
    } catch {
      return err(`SHIPWRIGHT_FULCIO_CHAIN cannot be read: ${path}`);
    }
  }

  async readText(path: string): Promise<string | null> {
    const res = await this.artifacts.read(path);
    return res.ok ? res.value : null;
  }

  async writeText(path: string, text: string): Promise<void> {
    await this.artifacts.write(path, text);
  }

  async gitDiffScope(baseRef: string): Promise<GitDiffScope> {
    try {
      const r = await this.runner.run({
        argv: ["git", "diff", "--numstat", `${baseRef}...HEAD`],
        cwd: this.cwd(),
        timeoutMs: 10_000,
      });
      if (r.exitCode === 0 && r.stdout.trim()) return parseNumstat(r.stdout);
      const wt = await this.runner.run({
        argv: ["git", "diff", "--numstat"],
        cwd: this.cwd(),
        timeoutMs: 10_000,
      });
      return wt.exitCode === 0 ? parseNumstat(wt.stdout) : { files: [], linesChanged: 0 };
    } catch {
      return { files: [], linesChanged: 0 };
    }
  }

  nowIso(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  async recordEvent(type: string, data: Readonly<Record<string, unknown>>): Promise<void> {
    await appendStateEntry(this.durability, TRUST_STREAM, type, this.nowIso(), data);
  }
}

/** Signs GitHub App requests and checks webhook signatures with Node's crypto. */
import { createHmac, createSign, timingSafeEqual } from "node:crypto";
import type { GithubAppAuth, GithubAppPort } from "../../contexts/integrations";
import type { AdapterError } from "../../shared/kernel/ports";
import { err, type Result } from "../../shared/kernel/result";
import { FetchGithubAppAuth } from "./github-app-token";

/** GitHub accepts at most ten minutes; it starts a minute ago, for clocks that differ. */
const SKEW_S = 60;
const LIFETIME_S = 540;

const base64url = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

export class NodeGithubApp implements GithubAppPort {
  constructor(
    private readonly auth: GithubAppAuth = new FetchGithubAppAuth(),
    private readonly now: () => number = Date.now,
  ) {}

  async installationToken(app: {
    readonly appId: string;
    readonly installationId: string;
    readonly privateKey: string;
  }): Promise<Result<string, AdapterError>> {
    let jwt: string;
    try {
      jwt = this.jwt(app.appId, app.privateKey);
    } catch {
      return err({ kind: "failed", message: "the private key could not sign the request" });
    }
    return this.auth.mintInstallationToken(jwt, app.installationId);
  }

  signatureMatches(body: string, signature: string, secret: string): boolean {
    const hex = /^sha256=([a-f\d]{64})$/i.exec(signature.trim())?.[1];
    if (!secret || !hex) return false;
    const expected = createHmac("sha256", secret).update(body, "utf8").digest();
    return timingSafeEqual(Buffer.from(hex, "hex"), expected);
  }

  private jwt(appId: string, privateKey: string): string {
    const now = Math.floor(this.now() / 1000);
    const claims = { iat: now - SKEW_S, exp: now + LIFETIME_S, iss: appId };
    const unsigned = `${base64url({ alg: "RS256", typ: "JWT" })}.${base64url(claims)}`;
    const signature = createSign("RSA-SHA256").update(unsigned).sign(privateKey, "base64url");
    return `${unsigned}.${signature}`;
  }
}

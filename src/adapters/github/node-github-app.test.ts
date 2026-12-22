import { describe, expect, test } from "bun:test";
import { createHmac, createVerify, generateKeyPairSync } from "node:crypto";
import { ok } from "../../shared/kernel/result";
import { NodeGithubApp } from "./node-github-app";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

describe("NodeGithubApp", () => {
  test("signs a request that GitHub can check with the public key", async () => {
    let sent = { jwt: "", installationId: "" };
    const auth = {
      mintInstallationToken: async (jwt: string, installationId: string) => {
        sent = { jwt, installationId };
        return ok("ghs_x");
      },
    };
    const app = new NodeGithubApp(auth, () => 1_000_000_000);
    const token = await app.installationToken({ appId: "7", installationId: "9", privateKey });
    expect(token).toEqual(ok("ghs_x"));
    expect(sent.installationId).toBe("9");
    const [head = "", claims = "", signature = ""] = sent.jwt.split(".");
    const verifier = createVerify("RSA-SHA256").update(`${head}.${claims}`);
    expect(verifier.verify(publicKey, signature, "base64url")).toBe(true);
    const read = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());
    expect(read(head)).toEqual({ alg: "RS256", typ: "JWT" });
    expect(read(claims)).toEqual({ iat: 999_940, exp: 1_000_540, iss: "7" });
  });

  test("a key that is no key is an error, not a crash", async () => {
    const app = new NodeGithubApp();
    const token = await app.installationToken({
      appId: "7",
      installationId: "9",
      privateKey: "nonsense",
    });
    expect(token.ok).toBe(false);
  });

  test("checks the signature of a webhook", () => {
    const app = new NodeGithubApp();
    const good = `sha256=${createHmac("sha256", "s").update("body").digest("hex")}`;
    expect(app.signatureMatches("body", good, "s")).toBe(true);
    expect(app.signatureMatches("Body", good, "s")).toBe(false);
    expect(app.signatureMatches("body", good, "t")).toBe(false);
    expect(app.signatureMatches("body", good, "")).toBe(false);
    expect(app.signatureMatches("body", good.slice(0, -2), "s")).toBe(false);
    expect(app.signatureMatches("body", "", "s")).toBe(false);
  });
});

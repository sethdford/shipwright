import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { err, ok } from "../../../shared/kernel/result";
import type { TrustPort } from "../trust-ports";
import { runTrust } from "./trust";

const RECEIPT = { commitSha: "abc123", verification: { testsPassed: true } };
const SUBJECT = "^https://github\\.com/o/r/";

function world(overrides: Partial<TrustPort> = {}) {
  const files = new Map([
    ["r.json", JSON.stringify(RECEIPT)],
    ["other.json", '{"hello":1}'],
    ["broken.json", "{"],
  ]);
  const events: string[] = [];
  const lines: string[] = [];
  const port: TrustPort = {
    sha256Hex: (text) => createHash("sha256").update(text).digest("hex"),
    signPayload: async (payload, keyId) => ({ keyid: keyId, alg: "ed25519", sig: `ok:${payload}` }),
    verifyPayload: async (payload, sig) => sig.sig === `ok:${payload}`,
    signSigstoreBundle: async (payload) =>
      ok(JSON.stringify({ mediaType: "bundle", dsseEnvelope: { payload } })),
    verifySigstoreBundle: async (raw) =>
      ok({
        verified: true,
        logIndex: 3,
        payloadBase64: JSON.parse(raw).dsseEnvelope.payload,
        oidcIssuer: "issuer",
        oidcSubject: "me",
        transparencyLogChecked: false,
      }),
    readText: async (path) => files.get(path) ?? null,
    writeText: async (path, text) => void files.set(path, text),
    gitDiffScope: async () => ({ files: ["docs/a.md"], size: { files: 1, lines: 3 } }),
    nowIso: () => "now",
    recordEvent: async (type) => void events.push(type),
    ...overrides,
  };
  const io = { out: (l: string) => void lines.push(l), err: (l: string) => void lines.push(l) };
  const run = (...args: string[]) => runTrust(args, port, io);
  return { run, files, events, said: () => lines.splice(0).join("\n") };
}

describe("trust sign and verify", () => {
  test("what was signed verifies, on the screen and as JSON", async () => {
    const w = world();
    expect(await w.run("sign", "r.json", "--out", "a.json")).toBe(0);
    expect(w.said()).toContain("alg=ed25519");
    expect(await w.run("verify", "a.json")).toBe(0);
    expect(w.said()).toContain("Attestation verified (commit=abc123");
    expect(await w.run("verify", "a.json", "--json")).toBe(0);
    expect(JSON.parse(w.said())).toMatchObject({ valid: true, digestValid: true });
    expect(w.events).toEqual(["trust.attested"]);
  });

  test("a receipt that was exchanged after signing is refused", async () => {
    const w = world({ verifyPayload: async () => true });
    await w.run("sign", "r.json");
    const envelope = JSON.parse(w.said());
    const statement = JSON.parse(atob(envelope.payload));
    statement.predicate.receipt.commitSha = "evil";
    envelope.payload = btoa(JSON.stringify(statement));
    w.files.set("a.json", JSON.stringify(envelope));
    expect(await w.run("verify", "a.json")).toBe(1);
    expect(w.said()).toContain("digestValid=false");
  });

  test("only a receipt is signed, and only an attestation is verified", async () => {
    const w = world();
    for (const file of ["gone.json", "broken.json", "other.json"]) {
      expect(await w.run("sign", file)).toBe(1);
      expect(await w.run("verify", file)).toBe(1);
    }
    expect(await w.run("sign")).toBe(1);
    expect(await w.run("verify")).toBe(1);
    expect(w.events).toEqual([]);
  });
});

describe("trust with Sigstore", () => {
  test("signs and verifies, and says what was not checked", async () => {
    const w = world();
    expect(await w.run("sign", "r.json", "--sigstore", "--out", "s.json")).toBe(0);
    w.said();
    expect(await w.run("verify", "s.json", "--expected-subject", SUBJECT)).toBe(0);
    expect(w.said()).toContain("log inclusion not checked");
    expect(await w.run("verify", "s.json", "--expected-subject", SUBJECT, "--json")).toBe(0);
    expect(JSON.parse(w.said())).toMatchObject({ valid: true, transparencyLogChecked: false });
    expect(await w.run("sign", "r.json", "--sigstore")).toBe(0);
    expect(JSON.parse(w.said()).mediaType).toBe("bundle");
  });

  test("without the name of the signer nothing is accepted", async () => {
    const w = world();
    await w.run("sign", "r.json", "--sigstore", "--out", "s.json");
    expect(await w.run("verify", "s.json")).toBe(1);
    expect(w.said()).toContain("--expected-subject is required");
  });

  test("a refusal or a missing tool is a failure", async () => {
    const no = world({
      signSigstoreBundle: async () => err("no identity"),
      verifySigstoreBundle: async () => err("wrong signer"),
    });
    expect(await no.run("sign", "r.json", "--sigstore")).toBe(1);
    expect(no.said()).toContain("no identity");
    no.files.set("s.json", '{"mediaType":"bundle","dsseEnvelope":{}}');
    expect(await no.run("verify", "s.json", "--expected-subject", SUBJECT)).toBe(1);
    expect(no.said()).toContain("wrong signer");
    await no.run("verify", "s.json", "--expected-subject", SUBJECT, "--json");
    expect(JSON.parse(no.said())).toEqual({ valid: false, error: "wrong signer" });
    const without = world({ signSigstoreBundle: undefined, verifySigstoreBundle: undefined });
    without.files.set("s.json", '{"mediaType":"bundle","dsseEnvelope":{}}');
    expect(await without.run("sign", "r.json", "--sigstore")).toBe(1);
    expect(await without.run("verify", "s.json", "--expected-subject", SUBJECT)).toBe(1);
  });

  test("a bundle about another receipt is refused", async () => {
    const w = world();
    w.files.set("s.json", '{"mediaType":"bundle","dsseEnvelope":{"payload":"e30="}}');
    expect(await w.run("verify", "s.json", "--expected-subject", SUBJECT)).toBe(1);
    expect(w.said()).toContain("digest mismatch");
  });
});

describe("trust evaluate", () => {
  test("tells how much a person has to look", async () => {
    const w = world();
    expect(await w.run("evaluate")).toBe(0);
    expect(w.said()).toMatch(/^Tier [01] /);
    const risky = world({
      gitDiffScope: async () => ({ files: ["src/auth/login.ts"], size: { files: 1, lines: 9 } }),
    });
    expect(await risky.run("evaluate", "--json")).toBe(2);
    expect(JSON.parse(risky.said())).toMatchObject({ tier: 2, autoMergeAllowed: false });
    expect(risky.events).toEqual(["trust.evaluated"]);
  });

  test("a receipt that cannot be read is an error, not a missing receipt", async () => {
    const w = world();
    expect(await w.run("evaluate", "--receipt", "gone.json")).toBe(1);
    expect(await w.run("evaluate", "--receipt", "broken.json")).toBe(1);
    expect(w.events).toEqual([]);
  });
});

test("trust help and an unknown word", async () => {
  const w = world();
  expect(await w.run("help")).toBe(0);
  expect(await w.run("believe")).toBe(1);
});

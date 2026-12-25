import { expect, test } from "bun:test";
import { sha256Hex } from "./sha256";
import { signWots, wotsProblems } from "./wots";

const digest = sha256Hex("a receipt");
const signature = signWots("mpr", digest, "seed");

test("a signature fits its own digest and purpose, and no other", () => {
  expect(wotsProblems("mpr", signature, digest)).toEqual([]);
  expect(wotsProblems("mpr", signature, sha256Hex("another receipt"))).not.toEqual([]);
  expect(wotsProblems("sc", signature, digest)).not.toEqual([]);
});

test("keeps the form that receipts signed before have", () => {
  expect(signature.wotsPublicKeyHex).toBe(
    "37c4a1412ec63ce98319cb3a1bc457351efc2ee16ec45e63e57adb9e051757eb",
  );
});

test("a changed link or public key is found", () => {
  const [first = "", ...rest] = signature.wotsSignatureChains;
  const changed = { ...signature, wotsSignatureChains: [sha256Hex(first), ...rest] };
  expect(wotsProblems("mpr", changed, digest)).toEqual([
    "WOTS-SHA256-w16 chain #0 verification failed.",
  ]);
  const otherKey = { ...signature, wotsPublicKeyHex: digest };
  expect(wotsProblems("mpr", otherKey, digest)).toEqual(["wotsPublicKeyHex mismatch."]);
});

test("a malformed signature or digest is refused, not checked", () => {
  const short = { ...signature, wotsSignatureChains: signature.wotsSignatureChains.slice(1) };
  const notHex = {
    ...signature,
    wotsPublicKeyChains: signature.wotsPublicKeyChains.map(() => "z"),
  };
  for (const bad of [null, undefined, {}, short, notHex]) {
    expect(wotsProblems("mpr", bad, digest)).toHaveLength(1);
  }
  expect(wotsProblems("mpr", signature, "abc")).toHaveLength(1);
  expect(() => signWots("mpr", "abc", "seed")).toThrow("64 hex digits");
});

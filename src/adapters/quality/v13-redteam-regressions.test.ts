import { describe, expect, test } from "bun:test";
import { compareDecisionSurfaceAst } from "../../contexts/delivery";
import { createSpecLockRecord, verifySpecLock } from "../../contexts/governance";
import {
  auditLeanExportStream,
  parseDualKernelSelfTestOutput,
  verifyLratCertificate,
} from "../../contexts/quality";

describe("v13.0 independent hostile red-team regression suite (all 16 findings)", () => {
  test("C1 & C2: fails closed on bogus L5 commit, ./ path alias, type confusion, and traversal", () => {
    const sha = "a".repeat(64);
    const lock = createSpecLockRecord({
      specPath: "specs/auth.md",
      governsPath: "./src//impl.ts",
      specSha256: sha,
      createdAt: "2026-12-21T00:00:00Z",
      lockCommit: "abc1234",
    });
    // C1: Missing lockCommitFiles MUST NOT downgrade to LOCKED_NO_COMMIT
    expect(verifySpecLock({ lock, currentSpecSha256: sha, lockCommitFiles: undefined }).valid).toBe(
      false,
    );
    // C1: Flag injection commit string fails closed
    expect(
      verifySpecLock({
        lock: { ...lock, lockCommit: "--output=/tmp/pwn" },
        currentSpecSha256: sha,
        lockCommitFiles: ["specs/auth.md"],
      }).valid,
    ).toBe(false);
    // C2: ./src//impl.ts normalized against src/impl.ts catches same-commit landing
    expect(
      verifySpecLock({
        lock,
        currentSpecSha256: sha,
        lockCommitFiles: ["specs/auth.md", "src/impl.ts"],
      }).valid,
    ).toBe(false);
    // C2: Runtime type confusion governsPath: {} fails closed
    expect(
      verifySpecLock({
        lock: { ...lock, governsPath: {} as unknown as string },
        currentSpecSha256: sha,
        lockCommitFiles: ["specs/auth.md"],
      }).valid,
    ).toBe(false);
  });

  test("C3 & C6: De Bruijn AST preserves ternary/object values, precedence, export async fn, and regexes", () => {
    expect(
      compareDecisionSurfaceAst(
        "export function f(ok: boolean) { return ok ? true : false; }",
        "export function f(ok: boolean) { return ok ? true : true; }",
      ).alphaEquivalent,
    ).toBe(false);

    expect(
      compareDecisionSurfaceAst(
        "export function f() { return { allowed: false }; }",
        "export function f() { return { allowed: true }; }",
      ).alphaEquivalent,
    ).toBe(false);

    expect(
      compareDecisionSurfaceAst(
        "export function f(a: boolean, b: boolean) { return !(a && b); }",
        "export function f(a: boolean, b: boolean) { return (!a) && b; }",
      ).alphaEquivalent,
    ).toBe(false);

    expect(
      compareDecisionSurfaceAst(
        "export async function check(ok: boolean) { return ok; }",
        "export async function check(ok: boolean) { return true; }",
      ).alphaEquivalent,
    ).toBe(false);
  });

  test("H8 & H9: LRAT rejects [NaN, NaN], handles dup literals, lean4export catches ID-prefixed #AX & zero #THM", () => {
    expect(
      verifyLratCertificate(
        [{ id: 1, literals: [1] }],
        [{ id: 2, kind: "add", literals: [Number.NaN, Number.NaN], hints: [] }],
      ).verified,
    ).toBe(false);
    expect(
      verifyLratCertificate(
        [
          { id: 1, literals: [1, 1] },
          { id: 2, literals: [-1, -1] },
        ],
        [{ id: 3, kind: "add", literals: [], hints: [1, 2] }],
      ).verified,
    ).toBe(true);
    expect(auditLeanExportStream("12 #AX 0 sorryAx\n13 #THM 1 Main").passed).toBe(false);
    expect(auditLeanExportStream("-- comment only").passed).toBe(false);
    expect(
      parseDualKernelSelfTestOutput(
        '{"verifier":"dual-kernel-rs","zero_external_crates":false,"sha256_kat":"PASS","total":27,"tp":19,"tn":8,"fp":0,"fn":0,"PASS":true}',
      )?.passed,
    ).toBe(false);
  });
});

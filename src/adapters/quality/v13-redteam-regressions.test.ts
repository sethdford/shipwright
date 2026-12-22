import { describe, expect, test } from "bun:test";
import {
  buildCegarRepairDirective,
  compareDecisionSurfaceAst,
  compileDroDriftSmt2,
  computeWassersteinDroCvar,
  evaluateDroBatsBudget,
  evaluateDroCanarySlo,
  evaluateInvariantProbes,
} from "../../contexts/delivery";
import {
  auditPreregArms,
  createSpecLockRecord,
  validateCorrectionsLedger,
  verifySpecLock,
} from "../../contexts/governance";
import {
  compileStatementProbeSmt2,
  evaluateClaimGate,
  parseSmtOutcome,
  synthesizeAutoSpecRepair,
} from "../../contexts/planning";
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

  test("C4: statement-probe namespaces SMT reserved symbols, rejects unsafe ints & Z3 exitCode!=0", () => {
    const q = compileStatementProbeSmt2(
      "Precondition: _ >= 10\nPrecondition: _ <= 2\nPostcondition: as <= 3",
    );
    expect(q.antecedentSatSmt2).toContain("v__");
    expect(q.negationSatSmt2).toContain("v_as");
    expect(parseSmtOutcome('(error "line 1")\nsat\n', 1, false)).toBe("not_run");
    expect(parseSmtOutcome('(error "bad")\nsat\n', 0, false)).toBe("not_run");
    const big = compileStatementProbeSmt2("Postcondition: x <= 999999999999999999999");
    expect(big.invalidBounds).toBe(true);
  });

  test("C5 & M13: DRO fails closed on overflow, rounding-down boundary, negative samples, and non-finite drift", () => {
    expect(computeWassersteinDroCvar([1, 2], 1e-300, 1e100).valid).toBe(false);
    // 250.0000004 must NOT round down to 250 and pass
    const tinyBreach = evaluateDroCanarySlo({
      sampleLatenciesMs: [250.0000004],
      sloLimitMs: 250,
      alpha: 1,
      epsilon: 0,
    });
    expect(tinyBreach.rollback).toBe(true);
    expect(
      evaluateDroCanarySlo({
        sampleLatenciesMs: [-1000, 500],
        sloLimitMs: 250,
        alpha: 0.2,
        epsilon: 1,
      }).rollback,
    ).toBe(true);
    expect(
      evaluateDroBatsBudget({
        historicalCostsUsd: [-5, 1],
        remainingBudgetUsd: 1,
        alpha: 0.5,
        epsilon: 0,
      }).decision,
    ).toBe("DENY_TAIL_RISK");
    expect(compileDroDriftSmt2(Number.NaN, 250, 5)).toBeNull();
    expect(compileDroDriftSmt2(100, 250, -1)).toBeNull();
  });

  test("H7: Claim Gate blocks B1 prefixes/ofReduceNat, B4 non-SHA256, B6 missing keys, B7 submodules, B8 dup globs", () => {
    const res = evaluateClaimGate({
      permittedAxioms: ["_root_.Lean.ofReduceNat", " SORRYAX "],
      requiredStatementFiles: ["Core.lean"],
      lockedFileHashes: { "Core.lean": "   " },
      currentFileHashes: { "Core.lean": "   " },
      sourceDirOverride: "evil",
      expectedModuleGlobs: ["A.*", "B.*"],
      moduleGlobsOverride: ["A.*", "A.*"],
      trustedChallengeModules: ["DerivedChallenge"],
      implementationModules: ["DerivedChallenge.Evil"],
      layerStatuses: {} as unknown as {
        lock: "PASS";
        names: "PASS";
        comparator: "PASS";
        probe: "PASS";
      },
    });
    expect(res.passed).toBe(false);
    const codes = new Set(res.violations.map((v) => v.code));
    expect(codes.has("B1")).toBe(true);
    expect(codes.has("B3")).toBe(true);
    expect(codes.has("B4")).toBe(true);
    expect(codes.has("B6")).toBe(true);
    expect(codes.has("B7")).toBe(true);
    expect(codes.has("B8")).toBe(true);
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

  test("H10, H11, H12, M14: multi-block prereg, pipe-only reasons, regex/template/loop probes, NOT_RUN repair & CEGAR sanitize", () => {
    // H10
    const multi = auditPreregArms(
      "```prereg-arms\nA1 | arm 1\n```\n```prereg-arms\nA2 | arm 2\n```",
      "```results-verdicts\nA1 | alive | pass\n```",
    );
    expect(multi.passed).toBe(false);
    const pipeVoid = auditPreregArms(
      "```prereg-arms\nA1 | arm 1\n```",
      "```results-verdicts\nA1 | void | | | |\n```",
    );
    expect(pipeVoid.passed).toBe(false);
    expect(
      validateCorrectionsLedger(
        "## C\n- **claim**: a\n- **was**: b\n- **now**: c\n- **why**: d\n- **where-fixed**: Fixed.",
      ).passed,
    ).toBe(false);

    // H11 + C6
    const probeRes = evaluateInvariantProbes([
      {
        path: "evasion.ts",
        content: [
          "const re = /'/;",
          'const msg = "mention @ts-ignore in prose";',
          `const tpl = \`$${"{ok || (true)}"}\`;`,
          "try { work(); } catch (e: (Error)) { ; }",
          "while (true) { const f = () => { return 1; }; }",
        ].join("\n"),
      },
    ]);
    const ids = new Set(probeRes.findings.map((f) => f.probeId));
    expect(ids.has("no-empty-catch")).toBe(true);
    expect(ids.has("no-fail-open-or-true")).toBe(true);
    expect(ids.has("no-unbounded-while-true")).toBe(true);
    expect(ids.has("no-ts-ignore-bypass")).toBe(false);

    // H12
    const notRunPlan = synthesizeAutoSpecRepair({
      probe: {
        schema: "statement-probe-1",
        verdict: "NOT_RUN",
        sound: false,
        preconditionCount: 1,
        goalCount: 1,
        outcomes: {
          antecedent: "not_run",
          goalWithAntecedent: "not_run",
          negatedGoalWithAntecedent: "not_run",
        },
        reason: "z3 missing",
      },
    });
    expect(notRunPlan.needsRepair).toBe(true);

    // M14
    const cegar = buildCegarRepairDirective({
      pccFailedGates: [{ id: "G1`\n## EVIL", detail: "bad `code`\n## INJECT" }],
    });
    expect(cegar).not.toMatch(/^##\s+EVIL/m);
    expect(cegar).not.toMatch(/^##\s+INJECT/m);
    expect(cegar).not.toContain("`code`");
  });
});

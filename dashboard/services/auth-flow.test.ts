// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  constantTimeEqual,
  issueWorkerCredential,
  lookupConstantTime,
  OAuthStateStore,
  oauthStateFromCookie,
  redeemJoinToken,
  sanitizeJoinTokenMetadata,
  SlidingWindowRateLimiter,
  verifyWorkerCredential,
} from "./auth-flow";

describe("OAuthStateStore", () => {
  it("issues random states that verify once against the matching cookie", () => {
    const store = new OAuthStateStore();
    const a = store.issue(1000);
    const b = store.issue(1000);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
    expect(store.consume(a, a, 2000)).toBe(true);
    expect(store.consume(a, a, 2000)).toBe(false); // single use
  });
  it("rejects a missing, mismatched, unknown or expired state", () => {
    const store = new OAuthStateStore(600_000);
    const s = store.issue(0);
    expect(store.consume(null, s, 1)).toBe(false);
    expect(store.consume(s, null, 1)).toBe(false);
    expect(
      store.consume(s, `${s.slice(0, -1)}${s.endsWith("0") ? "1" : "0"}`, 1),
    ).toBe(false);
    expect(store.consume("f".repeat(64), "f".repeat(64), 1)).toBe(false);
    const late = store.issue(0);
    expect(store.consume(late, late, 600_001)).toBe(false);
  });
  it("a failed attempt with the right cookie still burns the state", () => {
    const store = new OAuthStateStore();
    const s = store.issue(0);
    expect(store.consume(s, "wrong", 1)).toBe(false);
    expect(store.consume(s, s, 1)).toBe(false);
  });
  it("reads the state cookie", () => {
    expect(oauthStateFromCookie("a=b; oauth_state=abc123; c=d")).toBe("abc123");
    expect(oauthStateFromCookie("a=b")).toBeNull();
    expect(oauthStateFromCookie(null)).toBeNull();
  });
});

describe("redeemJoinToken", () => {
  const tokens = () => [
    { token: "t1", used: false, max_workers: 2 },
    { token: "t2", used: true, used_at: "2026-01-01T00:00:00.000Z" },
  ];
  it("redeems an unused token once and marks it used", () => {
    const list = tokens();
    const r = redeemJoinToken(list, "t1", "2026-10-14T00:00:00.000Z");
    expect(r.ok).toBe(true);
    expect(list[0]).toMatchObject({
      used: true,
      used_at: "2026-10-14T00:00:00.000Z",
    });
    expect(redeemJoinToken(list, "t1", "2026-10-14T00:00:01.000Z")).toEqual({
      ok: false,
      reason: "used",
    });
  });
  it("refuses a used or unknown token", () => {
    expect(redeemJoinToken(tokens(), "t2", "x")).toEqual({
      ok: false,
      reason: "used",
    });
    expect(redeemJoinToken(tokens(), "nope", "x")).toEqual({
      ok: false,
      reason: "unknown",
    });
    expect(redeemJoinToken(tokens(), "", "x")).toEqual({
      ok: false,
      reason: "unknown",
    });
  });
});

describe("#8628 token helpers, worker credentials, and rate limiter", () => {
  it("constantTimeEqual and lookupConstantTime match exact tokens only", () => {
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("", "")).toBe(false);
    const map = new Map([["inv-1", { expires_at: "2030-01-01" }]]);
    expect(lookupConstantTime(map, "inv-1")?.[0]).toBe("inv-1");
    expect(lookupConstantTime(map, "inv-2")).toBeUndefined();
  });

  it("sanitizeJoinTokenMetadata strips raw secret tokens", () => {
    const raw = [
      {
        token: "secret-uuid-1",
        label: "gpu-box",
        max_workers: 4,
        created_at: "2026-10-14T00:00:00.000Z",
        used: false,
      },
      {
        token: "secret-uuid-2",
        label: "cpu-box",
        max_workers: 2,
        created_at: "2026-10-14T00:00:00.000Z",
        used: true,
        used_at: "2026-10-14T00:01:00.000Z",
        worker_id: "wrk_abc",
      },
    ];
    const meta = sanitizeJoinTokenMetadata(raw);
    expect(JSON.stringify(meta)).not.toContain("secret-uuid");
    expect(meta).toEqual([
      {
        label: "gpu-box",
        max_workers: 4,
        created_at: "2026-10-14T00:00:00.000Z",
        used: false,
      },
      {
        label: "cpu-box",
        max_workers: 2,
        created_at: "2026-10-14T00:00:00.000Z",
        used: true,
        used_at: "2026-10-14T00:01:00.000Z",
        worker_id: "wrk_abc",
      },
    ]);
  });

  it("issues and verifies per-worker credentials using SHA-256 hashes", () => {
    const { credential, record } = issueWorkerCredential(
      "rack-1",
      3,
      "2026-10-14T00:00:00.000Z",
    );
    expect(credential).toMatch(/^sww_[0-9a-f]{64}$/);
    expect(record.token_hash).not.toContain(credential);
    expect(verifyWorkerCredential([record], credential)).toEqual(record);
    expect(verifyWorkerCredential([record], "sww_wrong")).toBeNull();
    expect(verifyWorkerCredential([record], null)).toBeNull();
  });

  it("SlidingWindowRateLimiter enforces per-key window limits", () => {
    const rl = new SlidingWindowRateLimiter(2, 1000);
    expect(rl.allow("ip1", 100)).toBe(true);
    expect(rl.allow("ip1", 200)).toBe(true);
    expect(rl.allow("ip1", 300)).toBe(false);
    expect(rl.allow("ip2", 300)).toBe(true);
    expect(rl.allow("ip1", 1101)).toBe(true);
  });
});

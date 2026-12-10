import { describe, expect, test } from "bun:test";
import { FetchGithubAppAuth, type FetchLike } from "./github-app-token";

describe("FetchGithubAppAuth", () => {
  test("mints an installation token with Bearer JWT and validated installation id", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fakeFetch: FetchLike = async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ token: "ghs_test_token_123" }), { status: 201 });
    };
    const auth = new FetchGithubAppAuth(fakeFetch);
    const res = await auth.mintInstallationToken("header.payload.sig\n", "67890");
    expect(res).toEqual({ ok: true, value: "ghs_test_token_123" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.github.com/app/installations/67890/access_tokens");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.headers).toEqual({
      Authorization: "Bearer header.payload.sig",
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
    });
  });

  test("rejects empty JWT and non-numeric or path-traversal installation ids", async () => {
    let called = false;
    const fakeFetch: FetchLike = async () => {
      called = true;
      return new Response("{}");
    };
    const auth = new FetchGithubAppAuth(fakeFetch);
    expect((await auth.mintInstallationToken("   ", "67890")).ok).toBe(false);
    expect((await auth.mintInstallationToken("a.b.c", "../evil")).ok).toBe(false);
    expect((await auth.mintInstallationToken("a.b.c", "0")).ok).toBe(false);
    expect(called).toBe(false);
  });

  test("surfaces API error messages when GitHub rejects the token exchange", async () => {
    const fakeFetch: FetchLike = async () =>
      new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 });
    const auth = new FetchGithubAppAuth(fakeFetch);
    expect(await auth.mintInstallationToken("a.b.c", "12345")).toEqual({
      ok: false,
      error: { kind: "failed", message: "Bad credentials" },
    });
  });

  test("returns failed AdapterError on network error or non-JSON body", async () => {
    const netFail = new FetchGithubAppAuth(async () => {
      throw new Error("ECONNREFUSED");
    });
    expect(await netFail.mintInstallationToken("a.b.c", "12345")).toEqual({
      ok: false,
      error: { kind: "failed", message: "request failed: ECONNREFUSED" },
    });

    const badJson = new FetchGithubAppAuth(async () => new Response("oops", { status: 502 }));
    expect(await badJson.mintInstallationToken("a.b.c", "12345")).toEqual({
      ok: false,
      error: { kind: "failed", message: "HTTP 502: non-JSON response" },
    });
  });
});

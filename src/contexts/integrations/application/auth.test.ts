import { describe, expect, test } from "bun:test";
import { type FakeAnswer, fakeWorkspace } from "../../../testing/fake-workspace";
import { runAuth } from "./auth";

const FILE = "/home/.shipwright/auth.json";
const ADA = {
  login: "ada",
  token: "t-ada",
  user: { login: "ada", name: "Ada L", email: "a@x.io" },
};
const BOB = { login: "bob", token: "t-bob" };

function signedIn(users: unknown, active: string | null, answer?: (a: string) => FakeAnswer) {
  return fakeWorkspace({
    files: { [FILE]: JSON.stringify({ users, active_user: active }) },
    answer: (argv) => answer?.(argv.join(" ")),
  });
}

const stored = (w: ReturnType<typeof signedIn>) => JSON.parse(w.files.get(FILE) ?? "{}");

describe("auth", () => {
  test("nobody is signed in at first, or when the file is broken", async () => {
    const starts: Record<string, string>[] = [{}, { [FILE]: "{" }, { [FILE]: "{}" }];
    for (const files of starts) {
      const w = fakeWorkspace({ files });
      expect(await runAuth(["status"], w.ws, w.io)).toBe(0);
      expect(w.output()).toContain("Not logged in");
      expect(await runAuth(["users"], w.ws, w.io)).toBe(0);
      expect(w.output()).toContain("No users");
      expect(await runAuth(["token"], w.ws, w.io)).toBe(1);
    }
  });

  test("shows the active user, and the others", async () => {
    const w = signedIn([ADA, BOB], "ada");
    await runAuth(["status"], w.ws, w.io);
    expect(w.output()).toBe("Logged in as ada (Ada L)");
    await runAuth(["users"], w.ws, w.io);
    expect(w.output()).toBe("* ada (a@x.io)\n  bob (no email)");
    await runAuth(["token"], w.ws, w.io);
    expect(w.output()).toBe("t-ada");
    await runAuth(["user", "bob"], w.ws, w.io);
    expect(JSON.parse(w.output())).toEqual({ login: "bob" });
  });

  test("switch and logout change who is active", async () => {
    const w = signedIn([ADA, BOB], "ada");
    expect(await runAuth(["switch", "bob"], w.ws, w.io)).toBe(0);
    expect(stored(w).active_user).toBe("bob");
    expect(await runAuth(["logout"], w.ws, w.io)).toBe(0);
    expect(stored(w)).toEqual({ users: [ADA], active_user: "ada" });
    expect(await runAuth(["logout", "ada"], w.ws, w.io)).toBe(0);
    expect(stored(w)).toEqual({ users: [], active_user: null });
    expect(await runAuth(["logout"], w.ws, w.io)).toBe(1);
    expect(await runAuth(["switch"], w.ws, w.io)).toBe(1);
    expect(await runAuth(["switch", "eve"], w.ws, w.io)).toBe(1);
    expect(w.errors()).toContain("User not found: eve");
  });

  test("login takes the account of the GitHub CLI, and never prints the token", async () => {
    const w = signedIn([{ ...ADA, token: "old" }, BOB], "bob", (command) =>
      command === "gh auth token"
        ? { stdout: "t-new\n" }
        : { stdout: '{"login":"ada","name":"Ada","email":null,"id":7}' },
    );
    expect(await runAuth(["login"], w.ws, w.io)).toBe(0);
    expect(w.output()).toBe("Logged in as ada");
    const after = stored(w);
    expect(after.active_user).toBe("ada");
    expect(after.users).toHaveLength(2);
    expect(after.users[1]).toMatchObject({ token: "t-new", user: { login: "ada", name: "Ada" } });
    expect(after.users[1].user.email).toBeUndefined();
  });

  test("a login that fails signs nobody in", async () => {
    const out = signedIn([], null);
    expect(await runAuth(["login"], out.ws, out.io)).toBe(1);
    expect(out.errors()).toContain("gh auth login");
    for (const answer of [{ exitCode: 1 }, { stdout: "oops" }, { stdout: "null" }]) {
      const w = signedIn([], null, (c) => (c === "gh auth token" ? { stdout: "t" } : answer));
      expect(await runAuth(["login"], w.ws, w.io)).toBe(1);
      expect(stored(w).users).toEqual([]);
    }
  });

  test("help and an unknown word", async () => {
    const w = signedIn([], null);
    expect(await runAuth([], w.ws, w.io)).toBe(0);
    expect(w.output()).toContain("Usage:");
    expect(await runAuth(["sudo"], w.ws, w.io)).toBe(1);
  });
});

import { expect, test } from "bun:test";
import { FakeEnv } from "../../testing/fake-env-ports";
import { checkoutPreparer, PREPARE_ENV } from "./prepare-checkout";

/** A checkout with a lockfile whose `npm ci` ends as told. */
function world(npmCi: "works" | "fails" = "works") {
  const f = new FakeEnv();
  f.tree("/wt").set("package.json", "{}").set("package-lock.json", "v1");
  f.script = {
    "node --version": { stdout: "v22.0.0\n" },
    "npm ci": (cwd) => {
      if (npmCi === "fails") return { exitCode: 1, stderr: "npm error E404 no such package" };
      f.tree(cwd).set("node_modules/x/index.js", "x");
      return {};
    },
  };
  const prepare = (mode: string, more = {}) =>
    checkoutPreparer({ [PREPARE_ENV]: mode, ...more }, () => f.ports());
  return { f, prepare };
}

test("only the daemon's pipeline prepares its checkout, and the cache switch turns it off", () => {
  const { prepare } = world();
  expect(checkoutPreparer({}, () => world().f.ports())).toBeUndefined();
  expect(prepare("yes")).toBeUndefined();
  expect(prepare("full", { SW_ENV_CACHE: "off" })).toBeUndefined();
});

test("a fresh worktree gets its packages installed, the next one gets them from the cache", async () => {
  const { f, prepare } = world();
  expect(await prepare("full")?.("/wt")).toContain("Packages installed with the detected recipe");
  expect(f.tree("/wt").get("node_modules/x/index.js")).toBe("x");
  f.tree("/next").set("package.json", "{}").set("package-lock.json", "v1");
  expect(await prepare("full")?.("/next")).toContain("Packages restored from the cache");
});

test("nothing is installed in a worktree that an earlier try used", async () => {
  const { f, prepare } = world();
  expect(await prepare("restore")?.("/wt")).toContain("No cached packages fit");
  expect(f.ran.some((r) => r.argv[0] === "npm")).toBe(false);
});

test("says why the packages are missing", async () => {
  expect(await world("fails").prepare("full")?.("/wt")).toContain(
    "`npm ci` failed: npm error E404",
  );
  const plain = new FakeEnv();
  plain.tree("/wt").set("README.md", "");
  const said = await checkoutPreparer({ [PREPARE_ENV]: "full" }, () => plain.ports())?.("/wt");
  expect(said).toContain("No packages to install were recognised");
});

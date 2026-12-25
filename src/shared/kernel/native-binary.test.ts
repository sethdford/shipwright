import { expect, test } from "bun:test";
import { resolveNativeBinary, runNative } from "./native-binary";

const PREBUILT = "/pkg/native/x-rs/target/release/x-rs";
const CACHED = "/h/.shipwright/native-target/x-rs/release/x-rs";

interface Machine {
  readonly built?: readonly string[];
  readonly newerSourceThan?: readonly string[];
  readonly buildExit?: number;
  readonly os?: string;
}

function machine({ built = [], newerSourceThan = [], buildExit = 0, os = "Linux" }: Machine) {
  const calls: string[] = [];
  const answer = (argv: readonly string[]): [number, string] => {
    const last = argv.at(-1) ?? "";
    if (argv[0] === "test") return [built.includes(last) ? 0 : 1, ""];
    if (argv[0] === "find") return [0, newerSourceThan.includes(last) ? "src/cic.rs\n" : ""];
    if (argv[0] === "uname") return [0, `${os}\n`];
    return argv.includes("cargo") ? [buildExit, ""] : [3, "ran"];
  };
  const run = async (argv: readonly string[]) => {
    calls.push(argv.join(" "));
    const [exitCode, stdout] = answer(argv);
    return { exitCode, stdout, stderr: "", timedOut: false };
  };
  const builds = () => calls.filter((call) => call.includes("cargo build"));
  return { home: "/h", cwd: "/work", packageRoot: "/pkg", run, builds };
}

test("takes the program from the package first, then the one it built before", async () => {
  const both = machine({ built: [PREBUILT, CACHED] });
  expect(await resolveNativeBinary(both, "x-rs")).toEqual({ ok: true, binaryPath: PREBUILT });
  const cached = machine({ built: [CACHED] });
  expect(await resolveNativeBinary(cached, "x-rs")).toEqual({ ok: true, binaryPath: CACHED });
  expect([...both.builds(), ...cached.builds()]).toEqual([]);
});

test("builds again when any source file is newer than the program", async () => {
  const ws = machine({ built: [CACHED], newerSourceThan: [CACHED] });
  expect(await resolveNativeBinary(ws, "x-rs")).toEqual({ ok: true, binaryPath: CACHED });
  expect(ws.builds()).toHaveLength(1);
});

test("hardens the build on Linux only", async () => {
  const linux = machine({});
  const mac = machine({ os: "Darwin" });
  await resolveNativeBinary(linux, "x-rs");
  await resolveNativeBinary(mac, "x-rs");
  expect(linux.builds()[0]).toStartWith("env RUSTFLAGS=");
  expect(mac.builds()[0]).toStartWith("cargo build --release");
});

test("runs the program, and says 127 when it cannot be built or started", async () => {
  const ws = machine({ built: [PREBUILT] });
  expect(await runNative(ws, "x-rs", ["--self-test"])).toEqual({
    binaryPath: PREBUILT,
    exitCode: 3,
    stdout: "ran",
    stderr: "",
  });
  const noCargo = await runNative(machine({ buildExit: 1 }), "x-rs", []);
  expect(noCargo).toMatchObject({ exitCode: 127, stderr: "x-rs build failed: cargo unavailable" });
  const nothingRuns = { home: "", cwd: "/work", run: () => Promise.reject(new Error("no shell")) };
  expect((await runNative(nothingRuns, "x-rs", [])).exitCode).toBe(127);
});
